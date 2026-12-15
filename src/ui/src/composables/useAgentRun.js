import { computed, ref, watch } from 'vue'
import { attachAgentRun, getHistoryMessages, getJson, getState, postJson, streamAgentRun } from '../api'
import { parseRefs } from '../convRefs'
import { replayAgents, replayChannel, reviewText } from '../teamReplay'
import { formatOutput, toViewMessages } from './useHistory'
import { lifeIdentity, lifeOffer } from '../life'

let seq = 0
const uid = () => 'm' + (++seq)
const EFFORT_VALUES = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']
const EFFORT_STORAGE_KEY = 'humanize-effort'

function readStoredEffort() {
  try {
    const value = typeof localStorage === 'undefined' ? null : localStorage.getItem(EFFORT_STORAGE_KEY)
    return EFFORT_VALUES.includes(value) ? value : 'high'
  } catch {
    return 'high'
  }
}

export function useAgentRun() {
  const msgs = ref([])
  const life = ref(null)
  // 临时交流只显示在打开邀请的对话下，不追加到真实记录。
  const turnMessages = computed(() => life.value?.messages ?? msgs.value)
  const steps = ref([])
  // 团队成员：主管（lead）的轨迹在 steps 里，每个成员各自一份
  const agents = ref([])
  const tokens = ref(0)
  const status = ref('连接中')
  const running = ref(false)
  const newChatBusy = ref(false)
  const effort = ref(readStoredEffort())
  const model = ref('')
  // 最近一次生成速度（token/s）：按本次任务累计的输出 token 数 ÷ 累计生成耗时
  const speed = ref(null)
  let speedTokens = 0
  let speedMs = 0
  const mode = ref('workspace')
  const modeBusy = ref(false)
  // 多 Agent 模式：默认关闭，从侧栏进入后主管才有团队工具
  const teamMode = ref(false)
  const teamAvailable = ref(false)
  // 频道消息（含私聊），供轨迹抽屉的「频道」页签展示
  const channel = ref([])
  const workspace = ref('')
  const defaultWorkspace = ref('')
  // 服务端当前进行中对话的 id，写入 URL 供刷新后恢复
  const conversationId = ref(null)
  // 手机发来的任务正在执行：这段时间会话被占用，页面上不能发起新任务
  const phoneRunning = ref(false)
  // 发送被拒绝时退回的文字，页面据此放回输入框
  let returnedText = ''
  const liveTitle = computed(() => {
    const first = msgs.value.find(m => m.kind === 'user')
    if (!first) return ''
    const text = first.text.replace(/\s+/g, ' ').trim()
    return text.length > 24 ? text.slice(0, 24) + '…' : text
  })

  watch(effort, (value) => {
    try {
      if (EFFORT_VALUES.includes(value)) localStorage.setItem(EFFORT_STORAGE_KEY, value)
    } catch {
      // 存储不可用时仅保留当前页面内的选择
    }
  })

  // 排队中的消息：任务运行期间发送的消息先放这里，当前任务结束后依次发出
  const queue = ref([])
  // 手动中止或出错后置为 true：排队消息留在对话里，不再自动发送
  const paused = ref(false)
  // 「立即发送」选中的排队消息：当前任务中止后优先发出它
  let interruptItem
  let activeController = null
  let streamingEl = null
  let thinkingEl = null

  function endThinking() {
    if (thinkingEl) thinkingEl.streaming = false
    thinkingEl = null
  }

  const isMember = (agentId) => Boolean(agentId) && agentId !== 'lead'
  const agentById = (id) => agents.value.find(agent => agent.id === id)
  const memberSteps = (agent) => agent.timeline.flatMap(entry => entry.kind === 'step' ? [entry.step] : [])

  function ensureAgent(id) {
    const existing = agentById(id)
    if (existing) return existing
    const agent = {
      id,
      role: id,
      model: '',
      task: '',
      status: 'running',
      // 思考、输出、工具调用按时间顺序排在一起
      timeline: [],
      usage: { inputTokens: 0, outputTokens: 0 }
    }
    agents.value.push(agent)
    return agent
  }

  function closeLive(agent) {
    const last = agent.timeline.at(-1)
    if (last && last.live) last.live = false
  }

  // 成员事件不进入主对话：思考、输出和工具调用都留在成员自己的轨迹里
  const MEMBER_EVENTS = new Set([
    'thinking_delta', 'message_delta', 'tool_call', 'tool_result',
    'llm_speed', 'context_compacting', 'context_compacted'
  ])

  function memberEvent(agent, ev) {
    const last = agent.timeline.at(-1)
    switch (ev.type) {
      case 'thinking_delta':
        if (last?.kind === 'thinking' && last.live) {
          last.text += ev.text
          break
        }
        closeLive(agent)
        agent.timeline.push({ id: uid(), kind: 'thinking', text: ev.text, live: true })
        break
      case 'message_delta':
        if (last?.kind === 'text' && last.live) {
          last.text += ev.text
          break
        }
        closeLive(agent)
        agent.timeline.push({ id: uid(), kind: 'text', text: ev.text, live: true })
        break
      case 'tool_call': {
        closeLive(agent)
        const step = { id: ev.callId, name: ev.name, args: ev.args, status: 'running', output: '', duration: 0 }
        agent.timeline.push({ id: ev.callId, kind: 'step', step })
        break
      }
      case 'tool_result': {
        const entry = agent.timeline.find(item => item.kind === 'step' && item.step.id === ev.callId)
        if (entry) {
          entry.step.status = ev.result.ok ? 'ok' : 'err'
          entry.step.output = formatOutput(ev.result.ok ? ev.result.data : ev.result.error)
        }
        break
      }
    }
  }

  // 审批或提问等待中：把对应 Agent 最近一个仍在执行的调用标为等待
  function markWaiting(agent, name) {
    const entries = agent ? agent.timeline : steps.value
    for (let i = entries.length - 1; i >= 0; i--) {
      const step = agent ? entries[i].step : entries[i]
      if (step?.name === name && step.status === 'running') {
        step.status = 'wait'
        return
      }
    }
  }

  function dispatch(ev) {
    const agent = isMember(ev.agentId) ? ensureAgent(ev.agentId) : null
    if (agent && MEMBER_EVENTS.has(ev.type)) {
      memberEvent(agent, ev)
      return
    }
    switch (ev.type) {
      case 'run_start':
        running.value = true
        status.value = '执行中'
        // 对话在第一条消息落库时才创建，稍后再取 id
        setTimeout(refreshConversationId, 300)
        speedTokens = 0
        speedMs = 0
        break

      case 'life_start': {
        const identity = { ...lifeIdentity(ev), id: ev.id, mode: ev.mode, date: ev.date, quote: ev.quote }
        if (life.value?.id === ev.id) Object.assign(life.value, identity)
        else {
          const last = msgs.value.at(-1)
          const direct = !msgs.value.some(m => m.tool === 'offer_life_save' && m.step?.life?.entry_id === ev.id)
          if (last?.kind === 'user' && direct) last.life = { ...identity, direct }
          life.value = { ...identity, start: true, messages: [] }
        }
        break
      }

      case 'llm_speed':
        speedTokens += ev.outputTokens
        speedMs += ev.generationMs
        if (speedTokens > 0 && speedMs >= 200) speed.value = Math.round(speedTokens / (speedMs / 1000))
        break

      case 'thinking_delta':
        streamingEl = null
        if (!thinkingEl) {
          turnMessages.value.push({ id: uid(), at: Date.now(), kind: 'thinking', text: '', streaming: true })
          thinkingEl = turnMessages.value.at(-1)
        }
        thinkingEl.text += ev.text
        break

      case 'message_delta':
        endThinking()
        if (!streamingEl) {
          // 回复头部显示模型 logo 与名字
          turnMessages.value.push({ id: uid(), at: Date.now(), kind: 'agent', text: '', streaming: true, model: model.value,
            agentName: life.value?.title, lifeMode: life.value?.mode })
          streamingEl = turnMessages.value.at(-1)
        }
        streamingEl.text += ev.text
        break

      case 'tool_call':
        endThinking()
        streamingEl = null
        steps.value.push({
          id: ev.callId,
          name: ev.name,
          args: ev.args,
          status: 'running',
          output: '',
          duration: 0
        })
        // 聊天里的调用卡片直接引用这一步，结果到达后会随之更新
        turnMessages.value.push({
          id: uid(), at: Date.now(),
          kind: 'chip',
          text: `调用 ${ev.name}`,
          tool: ev.name,
          step: steps.value[steps.value.length - 1]
        })
        break

      case 'tool_result': {
        const step = steps.value.find(s => s.id === ev.callId)
        if (step) {
          if (step.name === 'offer_life_save' && ev.result.ok) step.life = ev.result.data
          step.status = ev.result.ok ? 'ok' : 'err'
          step.output = formatOutput(ev.result.ok ? ev.result.data : ev.result.error)
        }
        break
      }

      case 'approval_request': {
        streamingEl = null
        markWaiting(agent, 'run_command')
        status.value = '等待确认'
        turnMessages.value.push({
          id: uid(), at: Date.now(),
          kind: 'approval',
          callId: ev.approvalId,
          command: ev.command,
          cwd: ev.cwd,
          risk: ev.risk,
          agentId: ev.agentId,
          agentRole: agent?.role,
          resolved: null
        })
        break
      }

      case 'question_request': {
        streamingEl = null
        markWaiting(null, 'ask_user')
        status.value = '等待回答'
        turnMessages.value.push({
          id: uid(), at: Date.now(),
          kind: 'question',
          callId: ev.questionId,
          title: ev.title,
          questions: ev.questions,
          resolved: null,
          answers: null,
          error: ''
        })
        break
      }

      case 'agent_spawned': {
        if (!isMember(ev.agentId)) break
        streamingEl = null
        const spawned = ensureAgent(ev.agentId)
        Object.assign(spawned, { role: ev.role, model: ev.model, task: ev.task, status: 'queued' })
        turnMessages.value.push({ id: uid(), at: Date.now(), kind: 'system', sys: 'spawn', text: `已派给成员「${ev.role}」（${ev.model}）` })
        break
      }

      case 'agent_status': {
        if (!isMember(ev.agentId)) break
        const member = ensureAgent(ev.agentId)
        member.status = ev.status
        member.usage = ev.usage
        // 被主管接管或升级后换了模型
        if (ev.model) member.model = ev.model
        break
      }

      case 'stall_alert': {
        if (!isMember(ev.agentId)) break
        const member = ensureAgent(ev.agentId)
        const text = `疑似卡住：${ev.reasons.join('；')}`
        member.timeline.push({ id: uid(), kind: 'alert', text })
        turnMessages.value.push({ id: uid(), at: Date.now(), kind: 'system', sys: 'stall', text: `成员「${member.role}」${text}` })
        break
      }

      case 'agent_review': {
        if (!isMember(ev.agentId)) break
        const member = ensureAgent(ev.agentId)
        const text = reviewText(ev)
        member.timeline.push({ id: uid(), kind: 'review', text })
        turnMessages.value.push({ id: uid(), at: Date.now(), kind: 'system', sys: 'review', text: `主管评价成员「${member.role}」：${text}` })
        break
      }

      case 'intervention': {
        if (!isMember(ev.agentId)) break
        const member = ensureAgent(ev.agentId)
        const text = `[${INTERVENE_MODE[ev.mode] ?? ev.mode}] ${ev.summary}`
        member.timeline.push({ id: uid(), kind: 'intervention', text })
        turnMessages.value.push({ id: uid(), at: Date.now(), kind: 'system', sys: 'intervene', text: `主管介入成员「${member.role}」：${text}` })
        break
      }

      case 'team_message': {
        const message = ev.message
        if (!channel.value.some((item) => item.id === message.id)) channel.value.push(message)
        // 派活和主管私聊不进主对话；交付和求助让用户看一眼
        if (message.kind !== 'report' && message.kind !== 'ask') break
        const role = agentById(message.from)?.role ?? message.from
        const label = message.kind === 'report' ? '交付' : '求助'
        turnMessages.value.push({ id: uid(), at: Date.now(), kind: 'system', sys: 'report', text: `成员「${role}」${label}：${clip(message.content, 160)}` })
        break
      }

      case 'context_compacting':
        endThinking()
        streamingEl = null
        status.value = '压缩上下文'
        break

      case 'context_compacted': {
        const pct = Math.round(ev.before / ev.window * 100)
        turnMessages.value.push({
          id: uid(), at: Date.now(),
          kind: 'system',
          text: `上下文已达 ${pct}%，已压缩较早对话（约 ${formatTokens(ev.before)} → ${formatTokens(ev.after)} tokens）`
        })
        status.value = '执行中'
        break
      }

      case 'run_end':
        finishRun(ev.status, ev.message, ev.detail)
        if (ev.usage) tokens.value += ev.usage.inputTokens + ev.usage.outputTokens
        if (ev.truncated) turnMessages.value.push({ id: uid(), at: Date.now(), kind: 'system', text: '回答可能被截断' })
        break
    }
  }

  async function initialize() {
    const state = await getState()
    applyState(state)
    status.value = running.value ? '执行中' : '待命'
    if (state.active_run) await resume(state.active_run)
  }

  // 刷新时任务仍在后台执行：还原任务开始前的消息，再接上事件流（先回放，后实时）
  async function resume(run) {
    running.value = false
    const id = conversationId.value
    let base = []
    if (id && run.base_messages > 0) {
      try {
        base = await fetchConversation(id, run.base_messages)
      } catch {
        // 还原失败时只显示这一轮任务
      }
    }
    msgs.value = base
    if (run.life) {
      const offer = base.map(lifeOffer).find(o => o?.id === run.life.id)
      life.value = { ...offer, ...run.life, title: offer?.title || '人生存档 · AI 模拟', messages: [] }
    }
    if (!run.life?.start) turnMessages.value.push({ id: uid(), at: Date.now(), kind: 'user', text: run.text })
    void startRun(run.text, true).then(advance)
  }

  async function setMode(next) {
    if (running.value || modeBusy.value || next === mode.value) return
    modeBusy.value = true
    try {
      applyState(await postJson('/api/permission', { mode: next }))
    } finally {
      modeBusy.value = false
    }
  }

  // 进入或退出多 Agent 模式；任务运行期间不能切换
  async function setTeamMode(enabled) {
    if (running.value || newChatBusy.value || modeBusy.value || enabled === teamMode.value) return
    modeBusy.value = true
    try {
      applyState(await postJson('/api/team-mode', { enabled }))
    } finally {
      modeBusy.value = false
    }
  }

  // 任务运行期间发送的消息先排队，当前任务正常结束后依次自动发出。
  // 中止或出错后暂停自动发送，排队消息留在对话里，悬浮可点「立即发送」。
  // 从第 index 条用户消息起改写：丢弃它及之后的内容，用新文本重新生成
  function rewind(index, text) {
    if (life.value) return
    const trimmed = text?.trim()
    if (!trimmed || running.value || newChatBusy.value) return
    const target = msgs.value.filter(m => m.kind === 'user')[index]
    if (!target) return
    msgs.value = msgs.value.slice(0, msgs.value.indexOf(target))
    queue.value = []
    paused.value = false
    void launch(trimmed, 0, index)
  }

  function openLife(offer, historyId) {
    if ((!conversationId.value && !historyId) || life.value || running.value || phoneRunning.value || newChatBusy.value || queue.value.length) return
    life.value = { ...offer, historyId, messages: [], start: true }
    run(offer.label)
  }

  function closeLife() {
    if (!life.value || running.value) return
    life.value = null
  }

  function run(text) {
    const trimmed = text?.trim()
    if (!trimmed || newChatBusy.value || (life.value && running.value)) return
    if (running.value) {
      // 多 Agent 模式下运行中发消息：直接进频道（@ 成员即投递给它，不 @ 发给所有人），不等任务结束。
      // 没有成员在跑时照旧排队
      if (teamMode.value && activeMembers.value.length > 0 && parseRefs(trimmed).refs.length === 0) {
        void postToChannel(trimmed)
        return
      }
      queue.value.push({ id: uid(), text: trimmed })
      return
    }
    paused.value = false
    void launch(trimmed)
  }

  /** 把消息发到频道；失败时退回排队，任务结束后照常发给主管，不丢字。 */
  async function postToChannel(content) {
    try {
      const { roles } = await postJson('/api/team/messages', { content })
      turnMessages.value.push({ id: uid(), at: Date.now(), kind: 'system', sys: 'channel', text: `已发到频道 → ${roles.join('、')}` })
      await loadChannel()
    } catch (error) {
      turnMessages.value.push({ id: uid(), at: Date.now(), kind: 'system', text: `未发到频道（${error.message}），已加入队列` })
      if (running.value) queue.value.push({ id: uid(), text: content })
      else void launch(content)
    }
  }

  /** 读取频道的完整消息列表（刷新后恢复、任务结束后回看）。 */
  async function loadChannel() {
    try {
      const data = await getJson('/api/team/channel')
      // 合并而不是替换：服务端只知道最近一次团队运行，更早的消息已在本地
      const known = new Set(channel.value.map((item) => item.id))
      const added = (data.messages ?? []).filter((item) => !known.has(item.id))
      if (added.length > 0) channel.value = [...channel.value, ...added].sort((a, b) => a.createdAt - b.createdAt)
    } catch {
      // 取不到时保留已有消息
    }
  }

  /** 仍在运行或排队的成员，供输入框的 @ 候选：[{ role, model }] */
  const activeMembers = computed(() =>
    agents.value
      .filter((agent) => !['done', 'blocked', 'cancelled', 'failed'].includes(agent.status))
      .map((agent) => ({ role: agent.role, model: agent.model }))
  )

  // 发出一条消息：直接开始新任务；有排队消息时等它结束后再依次发出。
  // 上一条任务的流刚结束时，服务端可能还在归档落库，这时发下一条会被 409 拒绝，稍候重试
  async function launch(text, attempt = 0, rewindIndex) {
    let result
    try {
      result = await startRun(text, false, rewindIndex)
      if (result === 'retry') {
        if (attempt >= 5) {
          result = 'error'
          finishRun('error', '服务端正忙于归档上一条任务，请稍后重试')
        } else {
          await new Promise(resolve => setTimeout(resolve, 150 * (attempt + 1)))
          return launch(text, attempt + 1, rewindIndex)
        }
      }
    } finally {
      if (result !== 'retry') advance(result)
    }
  }

  /** 执行一次任务并返回收尾原因（done / aborted / error / retry），不发下一条排队消息。 */
  async function startRun(text, resuming = false, rewindIndex) {
    if (running.value) return
    steps.value = []
    // 群聊里同一个对话的多次任务接着往下聊：之前的成员和频道消息保留，只有单 Agent 模式才清空
    if (!teamMode.value) {
      agents.value = []
      if (!resuming) channel.value = []
    }
    streamingEl = null
    thinkingEl = null
    running.value = true
    status.value = '执行中'
    const showUser = !resuming && !life.value?.start
    if (showUser) turnMessages.value.push({ id: uid(), at: Date.now(), kind: 'user', text })
    activeController = new AbortController()

    let result = 'done'
    let started = false
    try {
      const handlers = { signal: activeController.signal, onEvent: event => { started = true; dispatch(event) } }
      if (resuming) await attachAgentRun(handlers)
      else {
        // 推理强度取发出时的档位，排队中的消息不记住入队时的选择
        await streamAgentRun(text, {
          ...handlers,
          life: life.value ? { id: life.value.id, start: life.value.start, historyId: life.value.historyId } : undefined,
          conversationId: conversationId.value,
          effort: effort.value === 'ultra' ? 'max' : effort.value,
          rewind: rewindIndex
        })
      }
    } catch (error) {
      if (resuming && !started && error.status === 404) {
        // 重连时任务恰好已结束：直接显示已保存的完整对话
        running.value = false
        status.value = '待命'
        if (conversationId.value) await restoreConversation(conversationId.value).catch(() => {})
      } else if (!started && error.status === 412) {
        if (showUser) turnMessages.value.pop()
        status.value = '未发送'
        if (showUser) returnedText = text
        result = 'error'
      } else if (!started && error.status === 409 && phoneBusyMessage(error.message)) {
        // 手机发来的任务正在执行：请求没被受理。撤回刚加的用户消息，把文字交还给输入框，不重试
        if (showUser) turnMessages.value.pop()
        phoneRunning.value = true
        if (showUser) returnedText = text
        result = 'phone-busy'
      } else if (!started && error.status === 409) {
        // 请求没被受理：撤回刚加的用户消息，等一会重发
        if (showUser) turnMessages.value.pop()
        result = 'retry'
      } else {
        result = activeController.signal.aborted ? 'aborted' : 'error'
        // run_end 事件已经收尾过的话，这里不再重复
        if (running.value) finishRun(result, result === 'error' ? error.message : undefined)
      }
    } finally {
      activeController = null
      running.value = false
    }
    return result
  }

  // 一次任务结束后决定发哪条排队消息。
  // 手动中止或出错后暂停自动发送；「立即发送」触发的中止不算，其余排队消息照常自动发出
  function advance(result) {
    // 日常对话里已排队的消息不能自动发给刚进入的过去分身。
    if (life.value) return
    const interrupting = interruptItem !== undefined
    const next = interruptItem ?? (paused.value || result !== 'done' ? undefined : queue.value[0])
    interruptItem = undefined
    if (result !== 'done' && !interrupting) paused.value = true
    if (next) void launch(next.text)
  }

  // 中止当前任务并立刻发出这条排队消息；没有任务在跑时直接发送
  function sendNow(id) {
    const item = queue.value.find(entry => entry.id === id)
    if (!item) return
    queue.value.splice(queue.value.indexOf(item), 1)
    if (!running.value) {
      paused.value = false
      void launch(item.text)
      return
    }
    interruptItem = item
    void stop()
  }

  /** 手动中止当前任务；排队消息保留在对话里，暂停自动发送 */
  async function stop() {
    if (!running.value) return
    status.value = '正在中止'
    try {
      await postJson('/api/runs/stop')
    } finally {
      activeController?.abort()
    }
  }

  async function decide(callId, approved) {
    const msg = msgs.value.find(m => m.kind === 'approval' && m.callId === callId)
    if (!msg || msg.resolved) return
    msg.resolved = approved ? 'ok' : 'no'
    try {
      await postJson('/api/approvals', { id: callId, approved })
    } catch (error) {
      msg.resolved = null
      turnMessages.value.push({ id: uid(), at: Date.now(), kind: 'system', text: `审批提交失败：${error.message}` })
    }
  }

  async function answerQuestion(questionId, answers) {
    const msg = msgs.value.find(m => m.kind === 'question' && m.callId === questionId)
    if (!msg || msg.resolved || msg.submitting) return
    msg.submitting = true
    msg.error = ''
    try {
      await postJson('/api/questions', answers
        ? { id: questionId, answers }
        : { id: questionId, dismissed: true })
      msg.resolved = answers ? 'answered' : 'dismissed'
      msg.answers = answers
      if (running.value) status.value = '执行中'
    } catch (error) {
      msg.error = `提交失败：${error.message}`
    } finally {
      msg.submitting = false
    }
  }

  async function changeWorkspace(path) {
    if (running.value) return
    applyState(await postJson('/api/workspace', { path }))
  }

  async function newChat() {
    if (running.value || newChatBusy.value) return false
    newChatBusy.value = true
    try {
      const state = await postJson('/api/chat/new')
      resetLocal()
      applyState(state)
      return true
    } finally {
      newChatBusy.value = false
    }
  }

  /** 继续一条历史对话：它成为当前对话，之后的消息都追加在它后面。 */
  async function resumeChat(id) {
    if (running.value || newChatBusy.value || phoneRunning.value) return false
    newChatBusy.value = true
    try {
      const restored = await fetchConversation(id)
      const state = await postJson(`/api/chat/open/${encodeURIComponent(id)}`)
      if (state.conversation_id !== id) throw new Error('会话已切换，请重试')
      resetLocal()
      applyState(state)
      msgs.value = restored
      return true
    } finally {
      newChatBusy.value = false
    }
  }

  async function newChatIn(path) {
    if (!(await newChat())) return false
    if (path && path !== workspace.value) await changeWorkspace(path)
    return true
  }

  function applyState(state) {
    mode.value = state.permission
    model.value = state.model || ''
    workspace.value = state.workspace.current_directory
    defaultWorkspace.value = state.workspace.default_directory
    running.value = state.running
    phoneRunning.value = state.bridge_running === true
    conversationId.value = state.conversation_id ?? null
    teamMode.value = state.teamMode === true
    teamAvailable.value = state.teamAvailable === true
  }

  async function refreshConversationId() {
    try {
      const previous = conversationId.value
      const state = await getState()
      if (!newChatBusy.value && conversationId.value === previous && !previous) {
        conversationId.value = state.conversation_id ?? null
      }
    } catch {
      // 取不到时保留旧值
    }
  }

  // 刷新后把服务端保存的当前对话消息还原到界面，可继续对话
  async function fetchConversation(id, limit = Infinity) {
    const restored = []
    const calls = new Map()
    for (let offset = 0; offset < limit;) {
      const data = await getHistoryMessages(id, offset)
      restored.push(...toViewMessages(id, offset, data.messages.slice(0, limit - offset), calls))
      offset += data.messages.length
      if (!data.has_more || data.messages.length === 0) break
    }
    // 历史消息没有记录生成它的模型，头部显示当前配置的模型
    for (const message of restored) {
      if (message.kind === 'agent') message.model = model.value
    }
    return restored
  }

  async function restoreConversation(id) {
    msgs.value = await fetchConversation(id)
    // await restoreTeam(id)
  }

  // 刷新后把这个对话里以往的团队运行（成员、频道消息）还原出来，群聊界面才连得上
  async function restoreTeam(id) {
    if (agents.value.length > 0 || channel.value.length > 0) return
    try {
      const { runs } = await getJson(`/api/history/${encodeURIComponent(id)}/team`)
      agents.value = replayAgents(runs ?? [])
      channel.value = replayChannel(runs ?? [])
    } catch {
      // 没有团队记录或取不到时保持为空
    }
  }

  function finishRun(result, message, detail) {
    if (life.value && result === 'done') life.value.start = false
    running.value = false
    void refreshConversationId()
    status.value = result === 'done' ? '完成' : result === 'aborted' ? '已中止' : '错误'
    streamingEl = null
    thinkingEl = null
    turnMessages.value.forEach(m => {
      if (m.streaming) m.streaming = false
      if (m.kind === 'question' && !m.resolved) m.resolved = 'dismissed'
    })
    const allSteps = [...steps.value, ...agents.value.flatMap(memberSteps)]
    allSteps.forEach(s => {
      if (s.status === 'wait') {
        s.status = 'err'
        s.output = s.output || '用户已中止'
      }
    })
    if (result === 'aborted') turnMessages.value.push({ id: uid(), at: Date.now(), kind: 'system', text: '对话已中止' })
    if (result === 'error') turnMessages.value.push({ id: uid(), at: Date.now(), kind: 'system', text: message || '执行失败', detail })
  }

  function detachConversation(id) {
    if (conversationId.value !== id) return
    conversationId.value = null
    resetLocal()
  }

  function resetLocal() {
    life.value = null
    msgs.value = []
    steps.value = []
    agents.value = []
    channel.value = []
    queue.value = []
    paused.value = false
    interruptItem = undefined
    tokens.value = 0
    speed.value = null
    speedTokens = 0
    speedMs = 0
    status.value = '待命'
    streamingEl = null
    thinkingEl = null
  }

  /** 取回因会话切换或手机任务占用而未发送的文字。 */
  function takeReturnedText() {
    const text = returnedText
    returnedText = ''
    return text
  }

  /** 桥接开关变化后调用：重新读取会话是否正被手机任务占用。 */
  async function refreshPhoneRunning() {
    try {
      phoneRunning.value = (await getState()).bridge_running === true
    } catch {
      // 读不到时保留已有的判断
    }
  }

  return {
    life, openLife, closeLife,
    msgs, steps, agents, channel, activeMembers, tokens, status, running, newChatBusy, effort, model, speed, mode, modeBusy, workspace,
    defaultWorkspace, liveTitle, queue, teamMode, teamAvailable, phoneRunning,
    conversationId, restoreConversation, detachConversation,
    initialize, setMode, setTeamMode, run, rewind, sendNow, stop, decide, answerQuestion, changeWorkspace, newChat, newChatIn, resumeChat,
    loadChannel, refreshPhoneRunning, takeReturnedText
  }
}

/** 后端在手机任务执行期间返回 409；是这种原因时返回 true。 */
function phoneBusyMessage(message) {
  return typeof message === 'string' && message.includes('手机发来的任务')
}

const INTERVENE_MODE = {
  hint: '提示', tool: '代执行', pause: '暂停', resume: '恢复',
  takeover: '接管', escalate: '升级', replace: '替换'
}

function clip(text, max) {
  return text.length > max ? `${text.slice(0, max)}…` : text
}

function formatTokens(value) {
  return value >= 10000 ? `${Math.round(value / 1000)}K` : String(value)
}
