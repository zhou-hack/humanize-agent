import { performance } from 'node:perf_hooks'
import type { LifeIdentity, LifeMemory, LifeTurn } from './life.js'
import type { AgentEvent } from './events.js'
import type {
  LlmClient,
  LlmImageBlock,
  LlmEffort,
  LlmMessage,
  LlmRequest,
  LlmResponse,
  LlmToolResultBlock,
  LlmToolUseBlock
} from '../llm/types.js'
import type { MemoryService } from '../memory/index.js'
import { renderPrompt } from '../prompt/loader.js'
import type { StoredMessage } from '../memory/store.js'
import type { ToolExecutor } from '../tools/tool_calling/executor.js'
import type { ToolRegistry } from '../tools/tool_calling/registry.js'
import type { ToolCall, ToolContext, ToolResult } from '../tools/tool_calling/types.js'
import {
  COMPACT_THRESHOLD,
  CHARS_PER_TOKEN,
  KEEP_RECENT_RATIO,
  estimateTokens,
  findCompactionSplit,
  fitTranscript,
  prependSummary,
  renderTranscript
} from './compact.js'
import { DEFAULT_TOOL_LIMITS, ToolBudget, type ToolLimits } from './tool_limits.js'

export { MAX_PARALLEL_TOOL_CALLS, MAX_TOOL_CALLS, MAX_TOOL_ROUNDS } from './tool_limits.js'

export const DEFAULT_AGENT_TIMEOUT_MS = 120_000
export const DEFAULT_MAX_CONTEXT_CHARS = 100_000
/** 连续这么多批工具调用全部失败后，不再给工具，要求模型直接说明情况。 */
export const MAX_FAILED_TOOL_BATCHES = 3

const OLD_TOOL_RESULT_CHARS = 1000
const MIN_CONTENT_CHARS = 64
const TOOL_RESULT_TRUNCATION_MARK = '…[旧工具结果已截断]'
const TEXT_TRUNCATION_MARK = '…[内容已截断]'

export type AgentErrorCode = 'aborted' | 'timeout' | 'tool_round_limit'

export class AgentError extends Error {
  constructor(
    readonly code: AgentErrorCode,
    message: string
  ) {
    super(message)
    this.name = 'AgentError'
  }
}

export type { AgentEvent, TeamEvent, TeamMessage, WorkerStatus } from './events.js'

/** 轮与轮之间插入模型上下文的消息；只发给模型，不写入会话。 */
export interface Interjection {
  /** 标注在文本前的来源，如「群聊 · 用户 @你」「主管 · 介入」。 */
  from: string
  text: string
  /** 来自用户或主管的直接指示；缺省按不可信输入处理。 */
  trusted?: boolean
  /** 发送方接触过不可信内容：读到它之后本轮不能写核心记忆。 */
  tainted?: boolean
}

export interface AgentOptions {
  life?: LifeMemory
  /** 省略表示成员模式：不读写主会话，对话只保留在本次运行的内存里。 */
  memory?: Pick<MemoryService, 'initialize' | 'startConversation' | 'recordMessage' | 'store' | 'growth' | 'getInitializationContext'>
  llm: LlmClient
  registry: ToolRegistry
  executor: ToolExecutor
  /** 事件与工具上下文里的 Agent 标识；主管为 'lead'，成员为成员 id。 */
  agentId?: string
  system?: string
  /** 每次运行时追加到系统提示末尾的动态部分（不进会话库），如当前可用的成员模型。 */
  dynamicSystem?: () => string
  timeoutMs?: number
  maxContextChars?: number
  /** 返回模型上下文窗口（token）；用量达 95% 时自动压缩较早的对话。每次运行前读取，可随设置热更新。 */
  contextTokens?: () => number | undefined
  /** 覆盖一次任务内的工具轮数、总调用次数与单批并行数上限。 */
  toolLimits?: Partial<ToolLimits>
  /** 每轮之间调用，取出待插入的消息（频道消息、主管提示、代执行的工具结果）。 */
  drainInterjections?: () => Interjection[]
  /**
   * 每轮请求前调用，取出上一轮之后才到的消息（主管用它读频道收件箱）。
   * 返回的消息只加进这一轮的系统提示，不写入消息历史：上一条消息可能是工具结果，
   * 再追加一条用户消息会让部分协议拒绝。
   */
  drainBeforeTurn?: () => Interjection[]
  /** 每轮开始前等待，用于主管暂停成员；等待期间暂停超时计时。 */
  gate?: () => Promise<void>
  /** 这些工具一旦成功执行，本次运行在回传结果后结束（成员的 report）。 */
  terminalTools?: readonly string[]
}

export interface AgentRunOptions {
  text: string
  webChat?: boolean
  life?: LifeTurn
  onLifeStart?: (identity: LifeIdentity) => void
  /** 只在发给模型时附加的说明，不写入对话记录，界面上也看不到。 */
  modelNote?: string
  images?: LlmImageBlock[]
  imageIds?: string[]
  effort?: LlmEffort
  signal?: AbortSignal
  timeoutMs?: number
  onEvent?: (event: AgentEvent) => void
}

export interface AgentRunResult {
  conversationId: string
  text: string
  response: LlmResponse
  toolRounds: number
  truncated: boolean
  /** 本次运行全部 LLM 调用的累计用量。 */
  usage: { inputTokens: number; outputTokens: number }
  /** 本次运行是否执行过返回不可信内容的工具。 */
  untrustedSeen: boolean
}

interface StoredToolResult {
  toolUseId: string
  name: string
  result: ToolResult
}

export class Agent {
  private readonly timeoutMs: number
  private readonly maxContextChars: number
  private readonly agentId: string
  private conversationId: string | null = null
  private messages: LlmMessage[] = []
  private system: string | undefined
  private runQueue: Promise<void> = Promise.resolve()
  /** 最近一次真实用量对应的消息数，用来估算其后新增内容。 */
  private usageAnchor: { tokens: number; count: number } | null = null
  /** 本次运行的工具上下文；运行结束后清空。 */
  private activeContext: ToolContext | undefined
  /** 当前使用的模型客户端；跨厂商接管时在轮边界换掉。 */
  private llm: LlmClient

  constructor(private readonly options: AgentOptions) {
    this.llm = options.llm
    this.timeoutMs = options.timeoutMs ?? DEFAULT_AGENT_TIMEOUT_MS
    this.maxContextChars = options.maxContextChars ?? DEFAULT_MAX_CONTEXT_CHARS
    this.agentId = options.agentId ?? 'lead'
    if (!Number.isInteger(this.maxContextChars) || this.maxContextChars < 1000) {
      throw new TypeError('maxContextChars 必须是不小于 1000 的整数')
    }
  }

  run(runOptions: AgentRunOptions): Promise<AgentRunResult> {
    const result = this.runQueue.then(() => this.runInternal(runOptions))
    this.runQueue = result.then(() => undefined, () => undefined)
    return result
  }

  private async runInternal(runOptions: AgentRunOptions): Promise<AgentRunResult> {
    const controller = new AbortController()
    const signal = controller.signal
    const onExternalAbort = (): void => {
      controller.abort(new AgentError('aborted', 'Agent 请求已取消'))
    }
    const timeoutMs = runOptions.timeoutMs ?? this.timeoutMs
    let remainingMs = timeoutMs
    let resumedAt = performance.now()
    let approvalDepth = 0
    let timer: NodeJS.Timeout | undefined
    const armTimeout = (): void => {
      if (signal.aborted) return
      timer = setTimeout(() => {
        controller.abort(new AgentError('timeout', 'Agent 请求已超时'))
      }, remainingMs)
    }
    const onApprovalStart = (): void => {
      approvalDepth += 1
      if (approvalDepth !== 1) return
      if (timer) clearTimeout(timer)
      timer = undefined
      remainingMs = Math.max(0, remainingMs - (performance.now() - resumedAt))
    }
    const onApprovalEnd = (): void => {
      if (approvalDepth === 0) return
      approvalDepth -= 1
      if (approvalDepth !== 0 || signal.aborted) return
      resumedAt = performance.now()
      armTimeout()
    }
    armTimeout()

    if (runOptions.signal?.aborted) {
      onExternalAbort()
    } else {
      runOptions.signal?.addEventListener('abort', onExternalAbort, { once: true })
    }

    const agentId = this.agentId
    const emit = (event: AgentEvent): void => { runOptions.onEvent?.(event) }
    const drain = (context: ToolContext): Interjection[] => {
      const items = this.options.drainInterjections?.() ?? []
      // 读到带污染标记的发送方的消息后，本轮不能写核心记忆
      if (items.some((item) => item.tainted)) context.untrustedSeen = true
      return items
    }
    const drainBefore = (context: ToolContext): string => {
      const items = this.options.drainBeforeTurn?.() ?? []
      if (items.length === 0) return ''
      if (items.some((item) => item.tainted)) context.untrustedSeen = true
      return renderInterjections(items)
    }
    let pendingToolUses: LlmToolUseBlock[] = []
    let completedToolResults: LlmToolResultBlock[] = []

    try {
      throwIfAborted(signal)
      await this.options.memory?.initialize()
      // 查看历史邀请时仅核对它所属的会话，不切换或重开历史。
      const conversation = runOptions.life?.historyId
        ? { id: runOptions.life.historyId }
        : this.options.memory ? await this.options.memory.startConversation() : { id: '' }
      throwIfAborted(signal)
      const life = runOptions.webChat ? this.options.life : undefined
      const simulate = async (turn: LifeTurn): Promise<AgentRunResult> => {
        if (!life) throw new Error('当前会话不支持人生存档')
        const request = await life.request(turn, conversation.id, runOptions.text)
        runOptions.onLifeStart?.(life.identity(turn.id, conversation.id))
        const response = await this.callLlm({ ...request, signal }, runOptions.onEvent, signal)
        throwIfAborted(signal)
        const text = responseText(response)
        life.accept(turn, conversation.id, request, text)
        return { conversationId: conversation.id, text, response, toolRounds: 0,
          truncated: isTruncatedResponse(response), usage: response.usage, untrustedSeen: false }
      }
      if (runOptions.life) return await simulate(runOptions.life)
      await this.prepareConversation(conversation.id)

      const context: ToolContext = {
        conversationId: conversation.id,
        imageIds: [...(runOptions.imageIds ?? [])],
        untrustedSeen: false,
        onApprovalStart,
        onApprovalEnd,
        agentId,
        signal
      }
      this.activeContext = context
      const usage = { inputTokens: 0, outputTokens: 0 }
      const user = await this.options.memory?.recordMessage({ role: 'user', content: runOptions.text })
      let lifeContext: Awaited<ReturnType<LifeMemory['prepare']>>
      if (life && user) {
        try {
          lifeContext = await life.prepare(user.message)
        } catch {
          console.warn('人生存档暂不可用，继续日常对话')
        }
      }
      const finish = (response: LlmResponse): AgentRunResult => {
        if (user) this.options.memory?.growth?.enqueue(user.message.id, lifeContext?.snapshot)
        return {
          conversationId: conversation.id,
          text: responseText(response),
          response,
          toolRounds,
          truncated: isTruncatedResponse(response),
          usage: { ...usage },
          untrustedSeen: context.untrustedSeen
        }
      }

      const note = runOptions.modelNote?.trim()
      const turnText = note ? `${withCurrentTime(runOptions.text)}\n\n${note}` : withCurrentTime(runOptions.text)
      this.messages.push({ role: 'user', content: turnText })
      const direct = lifeContext && !runOptions.images?.length ? life?.direct() : undefined
      if (direct && user) {
        this.options.memory?.growth?.enqueue(user.message.id, lifeContext?.snapshot)
        return await simulate(direct)
      }
      let images = runOptions.images

      let toolRounds = 0
      let failedBatches = 0
      const budget = new ToolBudget(
        { ...DEFAULT_TOOL_LIMITS, ...this.options.toolLimits },
        new Set(this.options.registry.list().filter((tool) => tool.repeatable).map((tool) => tool.name))
      )
      const terminalTools = new Set(this.options.terminalTools ?? [])
      while (true) {
        throwIfAborted(signal)
        await this.waitGate(signal, onApprovalStart, onApprovalEnd)
        // 配了闸门的 Agent 可能被暂停：暂停期间才到的消息在恢复后这一轮请求前并入上一条用户消息，不必多等一批工具
        if (this.options.gate) {
          const late = drain(context)
          if (late.length > 0) this.appendToLastUserMessage(renderInterjections(late))
        }
        const turnNote = drainBefore(context)
        const failureStop = failedBatches >= MAX_FAILED_TOOL_BATCHES
        const finalizing = toolRounds >= budget.limits.maxRounds || budget.exhausted || failureStop
        await this.compactIfNeeded(emit, signal)
        const request: LlmRequest = {
          messages: limitContextMessages(this.messages, this.limitChars()),
          system: withTurnNote(finalizing ? withToolRoundLimit(this.systemForRun(), failureStop) : this.systemForRun(), turnNote),
          tools: finalizing ? undefined : this.options.registry.list().filter(t => t.name !== 'offer_life_save' || lifeContext),
          ...(runOptions.effort !== undefined ? { effort: runOptions.effort } : {}),
          signal
        }
        // 候选仅附在本轮请求中，不进入普通会话的历史、压缩或之后的轮次。
        const current = request.messages.findIndex(m => m.role === 'user' && m.content === turnText)
        if (lifeContext && current >= 0) {
          request.system = withTurnNote(request.system, renderPrompt('init/life-offer'))
          request.messages = request.messages.slice()
          request.messages[current] = { role: 'user', content: lifeContext.note + '\n' + turnText }
        }
        // 图片只随当前请求发送，不进入账本、历史压缩或后续回合。
        let response: LlmResponse
        const index = images?.length ? current : -1
        if (images?.length && index >= 0) {
          const messages = request.messages.slice()
          messages[index] = { role: 'user', content: [{ type: 'text', text: String(messages[index]!.content) }, ...images] }
          try {
            response = await this.callLlm({ ...request, messages }, runOptions.onEvent, signal)
          } catch (error) {
            if ((error as { code?: string }).code !== 'invalid_request' || runOptions.onEvent) throw error
            images = undefined
            const fallback = request.messages.slice()
            fallback[index] = { role: 'user', content: turnText + '\n当前模型未接受图片，只能看到文件路径。' }
            response = await this.callLlm({ ...request, messages: fallback }, runOptions.onEvent, signal)
          }
        } else {
          response = await this.callLlm(request, runOptions.onEvent, signal)
        }
        // 收尾轮已不提供工具，模型仍请求调用时丢弃这些调用，用它已给出的文字作答，而不是报错丢掉整次任务
        if (finalizing && response.content.some((block) => block.type === 'tool_use')) {
          response = withoutToolUse(response)
        }

        await this.options.memory?.recordMessage({ role: 'assistant', content: response.content })
        this.messages.push({ role: 'assistant', content: response.content })
        this.usageAnchor = {
          tokens: response.usage.inputTokens + response.usage.outputTokens,
          count: this.messages.length
        }
        usage.inputTokens += response.usage.inputTokens
        usage.outputTokens += response.usage.outputTokens

        const toolUses = response.content.filter(
          (block): block is LlmToolUseBlock => block.type === 'tool_use'
        )
        pendingToolUses = toolUses
        completedToolResults = []
        if (toolUses.length === 0) {
          const inbox = drain(context)
          if (inbox.length === 0) {
            return finish(response)
          }
          // 准备收尾时还有话要说：把消息作为新的用户消息追加，继续循环，而不是直接返回
          this.messages.push({ role: 'user', content: renderInterjections(inbox) })
          continue
        }

        toolRounds += 1
        const calls = toolUses.map((block): ToolCall => ({
          id: block.id,
          name: block.name,
          arguments: block.input
        }))
        for (const call of calls) {
          emit({ type: 'tool_call', agentId, round: toolRounds, call })
        }

        throwIfAborted(signal)
        const plan = budget.plan(calls)
        const runnable = plan.filter((item) => !item.rejected).map((item) => item.call)
        const executed = runnable.length > 0
          ? await waitFor(this.options.executor.executeBatch(runnable, context), signal)
          : []
        let nextExecuted = 0
        const results = plan.map((item): ToolResult | undefined => {
          if (item.rejected) return item.rejected
          const result = executed[nextExecuted]
          nextExecuted += 1
          if (result) budget.record(item.call, result)
          return result
        })

        let wrote = false
        for (const [index, call] of calls.entries()) {
          const result = results[index]
          if (!result) {
            throw new Error(`工具执行器缺少结果: ${call.id}`)
          }
          emit({
            type: 'tool_result',
            agentId,
            round: toolRounds,
            toolUseId: call.id,
            result
          })
          if (result.ok && this.options.registry.get(call.name)?.definition.effect !== 'read') wrote = true

          const content = JSON.stringify(result)
          const stored: StoredToolResult = { toolUseId: call.id, name: call.name, result }
          await this.options.memory?.recordMessage({ role: 'tool', content: stored, text: content })
          pendingToolUses = pendingToolUses.filter((block) => block.id !== call.id)
          completedToolResults.push({
            type: 'tool_result',
            toolUseId: call.id,
            content,
            isError: !result.ok
          })
        }

        const batchFailed = results.every((result) => !result?.ok)
        failedBatches = batchFailed ? failedBatches + 1 : 0
        // 把剩余预算和待处理消息告诉模型，让它自己收敛；只附在发给模型的结果上，不写入库
        const lastResult = completedToolResults.at(-1)
        if (lastResult) {
          const note = renderPrompt('session/tool-budget', {
            rounds: toolRounds,
            maxRounds: budget.limits.maxRounds,
            calls: budget.used,
            maxCalls: budget.limits.maxCalls
          })
          lastResult.content = `${lastResult.content}
${note}`
        }
        const inbox = drain(context)
        if (lastResult && inbox.length > 0) {
          lastResult.content = `${lastResult.content}
${renderInterjections(inbox)}`
        }
        this.messages.push({ role: 'user', content: completedToolResults })
        pendingToolUses = []
        completedToolResults = []

        emit({
          type: 'round_end',
          agentId,
          round: toolRounds,
          failed: batchFailed,
          wrote,
          duplicates: budget.duplicates,
          calls: budget.used,
          usage: { ...usage },
          untrustedSeen: context.untrustedSeen
        })
        const ended = calls.some((call, index) => terminalTools.has(call.name) && results[index]?.ok === true)
        if (ended) {
          return finish(response)
        }
      }
    } catch (error) {
      if (pendingToolUses.length > 0 || completedToolResults.length > 0) {
        await this.recordInterruptedToolResults(pendingToolUses, completedToolResults, error, signal)
      }
      if (signal.aborted) {
        throw abortError(signal)
      }
      throw error
    } finally {
      clearTimeout(timer)
      this.activeContext = undefined
      this.options.life?.clearTurn()
      runOptions.signal?.removeEventListener('abort', onExternalAbort)
    }
  }

  /** 把文字并入最后一条用户消息（工具结果则附在最后一个结果后）；最后一条不是用户消息时另起一条。 */
  private appendToLastUserMessage(text: string): void {
    const last = this.messages.at(-1)
    if (!last || last.role !== 'user') {
      this.messages.push({ role: 'user', content: text })
      return
    }
    if (typeof last.content === 'string') {
      last.content = `${last.content}

${text}`
      return
    }
    const result = [...last.content].reverse().find((block) => block.type === 'tool_result')
    if (result && result.type === 'tool_result') result.content = `${result.content}
${text}`
    else last.content = [...last.content, { type: 'text', text }]
  }

  /** 每轮开始前等待主管放行；等待期间和人工审批一样暂停超时计时。 */
  private async waitGate(
    signal: AbortSignal,
    pause: () => void,
    resume: () => void
  ): Promise<void> {
    const gate = this.options.gate
    if (!gate) return
    pause()
    try {
      await waitFor(Promise.resolve(gate()), signal)
    } finally {
      resume()
    }
  }

  private async recordInterruptedToolResults(
    pendingToolUses: LlmToolUseBlock[],
    completedToolResults: LlmToolResultBlock[],
    error: unknown,
    signal: AbortSignal
  ): Promise<void> {
    const kind = interruptionKind(error, signal)
    const missingBlocks: LlmToolResultBlock[] = []

    for (const toolUse of pendingToolUses) {
      const result = interruptedToolResult(kind)
      const content = JSON.stringify(result)
      const stored: StoredToolResult = { toolUseId: toolUse.id, name: toolUse.name, result }
      await this.options.memory?.recordMessage({ role: 'tool', content: stored, text: content })
      missingBlocks.push({
        type: 'tool_result',
        toolUseId: toolUse.id,
        content,
        isError: true
      })
    }

    this.messages.push({
      role: 'user',
      content: [...completedToolResults, ...missingBlocks]
    })
  }

  /** 对话消息被外部改动（如截断重发）后，下次运行时从库里重新载入上下文。 */
  resetContext(): void {
    this.conversationId = null
  }

  /** 换模型客户端；只在轮边界（gate 里）调用，不打断进行中的 LLM 调用。 */
  setLlm(llm: LlmClient): void {
    this.llm = llm
  }

  /** 当前上下文的副本；跨厂商接管时用来生成交接摘要。 */
  snapshotMessages(): LlmMessage[] {
    return this.messages.map((message) => ({ ...message }))
  }

  /**
   * 跨厂商接管：用任务说明、交接摘要和最近的工具结果原文重建上下文，只留一条纯文本的用户消息。
   * 不带工具调用块，思考块和工具块的协议差异由各适配层自己过滤。
   */
  resetForHandoff(summary: string, recent: string): void {
    const first = this.messages[0]
    const task = typeof first?.content === 'string' ? first.content : renderTranscript(first ? [first] : [])
    const parts = [task]
    if (summary) parts.push(renderPrompt('session/handoff-summary', { summary }))
    if (recent) parts.push(`[以下是最近几次工具调用的结果原文，可直接使用]\n${recent}`)
    this.messages = [{ role: 'user', content: parts.join('\n\n') }]
    this.usageAnchor = null
  }

  /**
   * 在成员的工具集、执行器和上下文里代它执行一次工具调用（命令审核、人工审批、污染标记都一样）。
   * 成员没有在运行时抛出错误；不计入成员自己的工具预算。
   */
  async executeExternal(call: ToolCall): Promise<{ result: ToolResult; untrusted: boolean }> {
    const context = this.activeContext
    if (!context) throw new Error('Agent 当前没有在运行')
    const tool = this.options.registry.get(call.name)
    if (!tool) throw new Error(`工具不存在: ${call.name}`)
    const result = await this.options.executor.execute(call, context)
    return { result, untrusted: tool.definition.untrustedResult === true }
  }

  private async prepareConversation(conversationId: string): Promise<void> {
    // 成员模式没有会话库：每次运行都从系统提示和本次任务说明开始
    if (!this.options.memory) {
      this.messages = []
      this.system = this.options.system
      this.usageAnchor = null
      return
    }
    if (this.conversationId === conversationId) return

    const storedMessages = this.options.memory.store.listMessages(conversationId)
    const context = await this.options.memory.getInitializationContext(conversationId)
    this.messages = restoreMessages(storedMessages)
    this.system = composeSystem(this.options.system, context.core, context.recent)
    this.conversationId = conversationId
    this.usageAnchor = null
  }

  private contextWindow(): number | undefined {
    const value = this.options.contextTokens?.()
    return value !== undefined && Number.isFinite(value) && value > 0 ? value : undefined
  }

  /** 配置了上下文窗口时，硬上限按窗口折算；否则沿用固定字符上限。 */
  private limitChars(): number {
    const window = this.contextWindow()
    return window ? Math.max(1000, Math.floor(window * CHARS_PER_TOKEN)) : this.maxContextChars
  }

  private currentTokens(): number {
    const anchor = this.usageAnchor
    if (anchor) return anchor.tokens + estimateTokens(this.messages.slice(anchor.count))
    return estimateTokens(this.messages) + Math.ceil((this.systemForRun()?.length ?? 0) / CHARS_PER_TOKEN)
  }

  /** 本次运行的系统提示：固定部分加上每次运行现取的动态部分。 */
  private systemForRun(): string | undefined {
    const dynamic = this.options.dynamicSystem?.().trim()
    if (!dynamic) return this.system
    return this.system ? `${this.system}\n${dynamic}` : dynamic
  }

  /** 上下文用量达到窗口的 95% 时，把较早的对话压缩成摘要，只保留最近的消息。 */
  private async compactIfNeeded(
    emit: (event: AgentEvent) => void,
    signal: AbortSignal
  ): Promise<void> {
    const window = this.contextWindow()
    if (!window) return
    const before = this.currentTokens()
    if (before < window * COMPACT_THRESHOLD) return

    // 保留预算不超过窗口比例，也不超过现有内容的 40%，确保超阈值时确实有较早内容被压缩。
    const keepChars = Math.min(
      Math.floor(window * KEEP_RECENT_RATIO * CHARS_PER_TOKEN),
      Math.floor(JSON.stringify(this.messages).length * 0.4)
    )
    const split = findCompactionSplit(this.messages, keepChars)
    if (split <= 0) return

    emit({ type: 'context_compacting', agentId: this.agentId, percent: Math.round(before / window * 100) })
    let summary: string
    try {
      const transcript = fitTranscript(
        renderTranscript(this.messages.slice(0, split)),
        Math.floor(window * CHARS_PER_TOKEN * 0.6)
      )
      const response = await waitFor(this.llm.complete({
        system: renderPrompt('task/compact'),
        messages: [{ role: 'user', content: transcript }],
        maxTokens: 4096,
        signal
      }), signal)
      summary = responseText(response).trim()
    } catch (error) {
      if (signal.aborted) throw abortError(signal)
      // 摘要失败时不中断任务，交给硬上限截断兜底。
      return
    }
    if (!summary) return

    this.messages = prependSummary(
      this.messages.slice(split),
      renderPrompt('session/context-summary', { summary })
    )
    this.usageAnchor = null
    emit({
      type: 'context_compacted',
      agentId: this.agentId,
      before,
      after: this.currentTokens(),
      window
    })
  }

  private async callLlm(
    request: LlmRequest,
    onEvent: AgentRunOptions['onEvent'],
    signal: AbortSignal
  ): Promise<LlmResponse> {
    let firstDeltaAt: number | null = null
    const agentId = this.agentId
    const markDelta = (): void => { firstDeltaAt ??= performance.now() }
    const pending = onEvent
      ? this.llm.stream(
          request,
          (text) => { markDelta(); onEvent({ type: 'text_delta', agentId, text }) },
          (text) => { markDelta(); onEvent({ type: 'thinking_delta', agentId, text }) }
        )
      : this.llm.complete(request)
    const response = await waitFor(pending, signal)
    if (onEvent && firstDeltaAt !== null) {
      onEvent({
        type: 'llm_speed',
        agentId,
        outputTokens: response.usage.outputTokens,
        generationMs: performance.now() - firstDeltaAt
      })
    }
    return response
  }
}

type InterruptionKind = 'cancelled' | 'timeout' | 'limit' | 'unknown'

function interruptionKind(error: unknown, signal: AbortSignal): InterruptionKind {
  if (error instanceof AgentError && error.code === 'tool_round_limit') return 'limit'
  if (signal.aborted) {
    return abortError(signal).code === 'timeout' ? 'timeout' : 'cancelled'
  }
  return 'unknown'
}

function interruptedToolResultBlock(
  toolUse: LlmToolUseBlock,
  kind: InterruptionKind
): LlmToolResultBlock {
  return {
    type: 'tool_result',
    toolUseId: toolUse.id,
    content: JSON.stringify(interruptedToolResult(kind)),
    isError: true
  }
}

function interruptedToolResult(kind: InterruptionKind): ToolResult {
  if (kind === 'limit') {
    return {
      ok: false,
      error: {
        code: 'limit_exceeded',
        message: '工具轮数已达上限，本次调用未执行',
        retryable: true
      }
    }
  }
  if (kind === 'timeout') {
    return {
      ok: false,
      error: {
        code: 'timeout',
        message: '工具调用因请求超时而中断，结果未知；写入可能已经发生，请先读取确认状态',
        retryable: true
      }
    }
  }
  return {
    ok: false,
    error: {
      code: 'internal',
      message: kind === 'cancelled'
        ? '工具调用已取消，结果未知；写入可能已经发生，请先读取确认状态'
        : '上次请求在工具结果返回前中断，结果未知；写入可能已经发生，请先读取确认状态',
      retryable: false
    }
  }
}

function restoreMessages(storedMessages: StoredMessage[]): LlmMessage[] {
  const messages: LlmMessage[] = []
  let toolResults: LlmToolResultBlock[] = []
  let pendingToolUses: LlmToolUseBlock[] = []

  const flushToolResults = (): void => {
    for (const toolUse of pendingToolUses) {
      toolResults.push(interruptedToolResultBlock(toolUse, 'unknown'))
    }
    pendingToolUses = []
    if (toolResults.length === 0) return
    messages.push({ role: 'user', content: toolResults })
    toolResults = []
  }

  for (const message of storedMessages) {
    if (message.role === 'tool') {
      const stored = message.content as StoredToolResult
      toolResults.push({
        type: 'tool_result',
        toolUseId: stored.toolUseId,
        content: JSON.stringify(stored.result),
        isError: !stored.result.ok
      })
      pendingToolUses = pendingToolUses.filter((block) => block.id !== stored.toolUseId)
      continue
    }

    flushToolResults()
    const content = message.content as LlmMessage['content']
    messages.push({ role: message.role, content })
    pendingToolUses = message.role === 'assistant' && Array.isArray(content)
      ? content.filter((block): block is LlmToolUseBlock => block.type === 'tool_use')
      : []
  }
  flushToolResults()
  return messages
}

interface ContextGroup {
  messages: LlmMessage[]
  size: number
}

function limitContextMessages(messages: LlmMessage[], maxChars: number): LlmMessage[] {
  if (contextSize(messages) <= maxChars) return messages

  const limited = messages.map(cloneContextMessage)
  compressToolResults(limited, maxChars, OLD_TOOL_RESULT_CHARS)
  const groups = groupContextMessages(limited)
  const selected: ContextGroup[] = []
  let size = 0

  for (let index = groups.length - 1; index >= 0; index -= 1) {
    let group = groups[index] as ContextGroup
    if (selected.length === 0 && group.size > maxChars) {
      const latest = group.messages.map(cloneContextMessage)
      compressToolResults(latest, maxChars, MIN_CONTENT_CHARS)
      compressText(latest, maxChars)
      group = { messages: latest, size: contextSize(latest) }
    }
    if (selected.length > 0 && size + group.size > maxChars) break
    selected.unshift(group)
    size += group.size
  }

  return selected.flatMap((group) => group.messages)
}

function compressToolResults(messages: LlmMessage[], maxChars: number, minimum: number): void {
  let total = contextSize(messages)
  for (const message of messages) {
    if (!Array.isArray(message.content)) continue
    for (const block of message.content) {
      if (total <= maxChars) return
      if (block.type !== 'tool_result' || block.content.length <= minimum) continue
      const before = messageSize(message)
      const target = Math.max(minimum, block.content.length - (total - maxChars))
      block.content = truncateWithMark(block.content, target, TOOL_RESULT_TRUNCATION_MARK)
      total += messageSize(message) - before
    }
  }
}

function compressText(messages: LlmMessage[], maxChars: number): void {
  let total = contextSize(messages)
  for (const message of messages) {
    if (total <= maxChars) return
    if (typeof message.content === 'string') {
      if (message.content.length > MIN_CONTENT_CHARS) {
        const before = messageSize(message)
        const target = Math.max(MIN_CONTENT_CHARS, message.content.length - (total - maxChars))
        message.content = truncateWithMark(message.content, target, TEXT_TRUNCATION_MARK)
        total += messageSize(message) - before
      }
      continue
    }

    for (const block of message.content) {
      if (total <= maxChars) return
      if (block.type !== 'text' || block.text.length <= MIN_CONTENT_CHARS) continue
      const before = messageSize(message)
      const target = Math.max(MIN_CONTENT_CHARS, block.text.length - (total - maxChars))
      block.text = truncateWithMark(block.text, target, TEXT_TRUNCATION_MARK)
      total += messageSize(message) - before
    }
  }
}

function groupContextMessages(messages: LlmMessage[]): ContextGroup[] {
  const groups: ContextGroup[] = []
  for (let index = 0; index < messages.length; index += 1) {
    const current = messages[index] as LlmMessage
    const next = messages[index + 1]
    if (hasToolUse(current) && next && isToolResultMessage(next)) {
      const pair = [current, next]
      groups.push({ messages: pair, size: contextSize(pair) })
      index += 1
    } else {
      groups.push({ messages: [current], size: messageSize(current) })
    }
  }
  return groups
}

function hasToolUse(message: LlmMessage): boolean {
  return message.role === 'assistant' && Array.isArray(message.content) &&
    message.content.some((block) => block.type === 'tool_use')
}

function isToolResultMessage(message: LlmMessage): boolean {
  return message.role === 'user' && Array.isArray(message.content) &&
    message.content.some((block) => block.type === 'tool_result')
}

function cloneContextMessage(message: LlmMessage): LlmMessage {
  return {
    role: message.role,
    content: typeof message.content === 'string'
      ? message.content
      : message.content.map((block) => ({ ...block }))
  }
}

function contextSize(messages: LlmMessage[]): number {
  return JSON.stringify(messages).length
}

function messageSize(message: LlmMessage): number {
  return JSON.stringify(message).length
}

function truncateWithMark(content: string, target: number, mark: string): string {
  return content.slice(0, Math.max(0, target - mark.length)) + mark
}

function withCurrentTime(text: string): string {
  return renderPrompt('session/current-time', { time: formatCurrentTime(new Date()), text })
}

/** 把轮间收到的消息渲染成带来源标注的文本：用户与主管的指示和其余内容分开处理。 */
function renderInterjections(items: Interjection[]): string {
  const render = (list: Interjection[]): string =>
    list.map((item) => `[${item.from}]\n${item.text}`).join('\n\n')
  const trusted = items.filter((item) => item.trusted)
  const others = items.filter((item) => !item.trusted)
  const parts: string[] = []
  if (trusted.length > 0) parts.push(`${renderPrompt('session/user-interjection')}\n${render(trusted)}`)
  if (others.length > 0) parts.push(`${renderPrompt('session/interjection')}\n${render(others)}`)
  return parts.join('\n\n')
}

function formatCurrentTime(date: Date): string {
  const pad = (value: number): string => String(value).padStart(2, '0')
  const offsetMinutes = -date.getTimezoneOffset()
  const offsetSign = offsetMinutes >= 0 ? '+' : '-'
  const absoluteOffset = Math.abs(offsetMinutes)
  const localTime = [
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`,
    `T${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`,
    `${offsetSign}${pad(Math.floor(absoluteOffset / 60))}:${pad(absoluteOffset % 60)}`
  ].join('')
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  return `${localTime}（${timezone}）`
}

function composeSystem(base: string | undefined, core: string, recent: string): string | undefined {
  const sections: string[] = []
  if (base?.trim()) sections.push(base.trim())
  if (core.trim()) sections.push(renderPrompt('init/memory-core', { content: core.trim() }))
  if (recent.trim()) sections.push(recent.trim())
  return sections.length > 0 ? sections.join('\n\n') : undefined
}

function withoutToolUse(response: LlmResponse): LlmResponse {
  const content = response.content.filter((block) => block.type !== 'tool_use')
  const hasText = content.some((block) => block.type === 'text' && block.text.trim().length > 0)
  if (!hasText) {
    content.push({ type: 'text', text: renderPrompt('session/tool-limit-reached') })
  }
  return { ...response, content, stopReason: 'end_turn' }
}

function withToolRoundLimit(system: string | undefined, failureStop = false): string {
  const instruction = renderPrompt(failureStop ? 'session/tool-failure-limit' : 'session/tool-round-limit')
  return system ? `${system}\n\n${instruction}` : instruction
}

/** 把本轮开始前才到的消息附在这一轮的系统提示末尾。 */
function withTurnNote(system: string | undefined, note: string): string | undefined {
  if (!note) return system
  return system ? `${system}\n\n${note}` : note
}

export function responseText(response: LlmResponse): string {
  return response.content.flatMap((block) => block.type === 'text' ? [block.text] : []).join('\n')
}

function isTruncatedResponse(response: LlmResponse): boolean {
  return response.stopReason === 'max_tokens' ||
    response.stopReason === 'max_output_tokens' ||
    response.stopReason === 'length'
}

function throwIfAborted(signal: AbortSignal): void {
  if (signal.aborted) throw abortError(signal)
}

function abortError(signal: AbortSignal): AgentError {
  return signal.reason instanceof AgentError
    ? signal.reason
    : new AgentError('aborted', 'Agent 请求已取消')
}

function waitFor<T>(pending: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(abortError(signal))

  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(abortError(signal))
    signal.addEventListener('abort', onAbort, { once: true })
    pending.then(
      (value) => {
        signal.removeEventListener('abort', onAbort)
        if (signal.aborted) {
          reject(abortError(signal))
        } else {
          resolve(value)
        }
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort)
        reject(signal.aborted ? abortError(signal) : error)
      }
    )
  })
}
