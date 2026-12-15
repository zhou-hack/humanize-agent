<script setup>
import EncoLogo from './EncoLogo.vue'
import { computed, nextTick, ref, watch } from 'vue'
import TrailScene from './TrailScene.vue'
import GrowthIcon from './GrowthIcon.vue'
import MessageItem from './MessageItem.vue'
import GroupThread from './GroupThread.vue'
import ModelAvatar from './ModelAvatar.vue'
import ToolIcon from './ToolIcon.vue'
import Composer from './Composer.vue'
import PhoneShare from './PhoneShare.vue'
import { argSummary } from '../toolSummary'
import { parseRefs } from '../convRefs'
import { homeIntro } from '../homeIntro'
import { lifeModes, withLifeOffers } from '../life'

const props = defineProps({
  view: { type: String, default: 'home' },
  title: { type: String, default: '' },
  msgs: { type: Array, required: true },
  life: Object,
  conversationId: String,
  sideClosed: Boolean,
  traceOpen: Boolean,
  /** 历史会话里有团队运行时，也可以打开轨迹抽屉回看。 */
  traceAvailable: Boolean,
  historyLoading: Boolean,
  historyError: { type: String, default: '' },
  historyHasMore: Boolean,
  weixinHistory: Boolean,
  queued: { type: Array, default: () => [] },
  composer: { type: Object, required: true },
  /** 群聊界面（多 Agent 模式）：主管、成员和频道消息按时间排在一起。 */
  team: Boolean,
  channel: { type: Array, default: () => [] },
  agents: { type: Array, default: () => [] },
  leadModel: { type: String, default: '' }
})
const emit = defineEmits([
  'open-life', 'close-life',
  'growth', 'send', 'stop', 'send-now', 'retry', 'edit', 'decide', 'answer', 'open-side', 'toggle-trace', 'fork',
  'update:mode', 'update:effort', 'select-workspace', 'history-more', 'history-retry', 'open-relay'
])

const SUGGESTIONS = [
  ['review', '本周复盘', '回顾进展与难点', '请帮我复盘本周的成长记录，找出一件下周值得继续做的事。'],
  ['resume', '简历打磨', '整理项目经历', '请从成长档案中找出适合写进实习简历的项目，帮我提炼有依据的成果。'],
  ['interview', '模拟面试', '练习项目表达', '请围绕我的项目经历模拟面试，每次只问一个问题。'],
  ['paths', '方向探索', '比较升学和就业', '结合我的经历，比较升学和就业两条路径，给我一个本周可以验证的建议。']
]
const TEAM_SUGGESTIONS = ['拆成几块并行做', '让两个模型互相审查', '调研后出方案', '修复报错并补测试']

// 群聊头部的参与者：主管加上所有出现过的成员（模型头像叠在一起）
const participants = computed(() => [
  { id: 'lead', name: '主管', model: props.leadModel },
  ...props.agents.map((agent) => ({ id: agent.id, name: agent.role, model: agent.model }))
])
const busyCount = computed(() => props.agents.filter((agent) => ['running', 'waiting', 'paused'].includes(agent.status)).length)
const scroller = ref(null)
const scene = computed(() => lifeModes[props.life?.mode])
const suggestions = computed(() => {
  const session = props.life
  if (!session || props.composer.running || session.start || session.messages.at(-1)?.kind !== 'agent'
    || session.messages.some(m => m.kind === 'user')) return []
  return scene.value?.prompts ?? []
})
let previousScroll
function openLife(offer) {
  previousScroll = scroller.value?.scrollTop
  emit('open-life', offer)
}

// 相邻的相同调用（同一工具、同一参数摘要，中间只隔着思考块）合并成一张卡片，显示 ×N；
// 夹在它们之间的思考块不再单独展示
const displayMsgs = computed(() => {
  const out = []
  // 读取对话只显示标题：标题取自对话列表和用户引用的历史对话卡片
  const titles = new Map((props.composer.conversations ?? []).map(c => [c.id, c.title]))
  for (const m of props.msgs) {
    if (m.kind !== 'user') continue
    for (const r of parseRefs(m.text).refs) if (r.kind === 'conversation' && r.title) titles.set(r.id, r.title)
  }
  for (const m of withLifeOffers(props.msgs, props.life?.id)) {
    if (m.kind === 'chip' && m.step) {
      let i = out.length - 1
      while (i >= 0 && out[i].kind === 'thinking') i--
      const prev = out[i]
      const isConv = m.tool === 'get_conversation'
      const convId = isConv ? m.step.args?.id : undefined
      // 同一个对话只对应一个 id，无论分页参数如何都合并
      const sig = isConv ? `${m.tool}|${convId}` : `${m.tool}|${argSummary(m.step.args)}`
      const label = isConv ? (titles.get(convId) || '历史对话') : undefined
      if (prev?.group && prev.sig === sig) {
        out.length = i + 1
        prev.group.push(m)
        continue
      }
      out.push({ ...m, sig, label, group: [m] })
    } else {
      out.push(m)
    }
  }
  return out
})
const composerRef = ref(null)
const intro = ref(homeIntro(new Date()))
let visit = 0
watch(() => props.view, (view, _, cleanup) => {
  if (view !== 'home') return
  const current = visit++
  const refresh = () => {
    const next = homeIntro(new Date(), current)
    if (composerRef.value?.hasDraft()) intro.value.date = next.date
    else intro.value = next
  }
  refresh()
  const timer = setInterval(refresh, 60000)
  document.addEventListener('visibilitychange', refresh)
  cleanup(() => {
    clearInterval(timer)
    document.removeEventListener('visibilitychange', refresh)
  })
}, { immediate: true })

// 重试只给实时对话里、任务已结束时的最后一条回复
const retryId = computed(() => {
  if (props.view !== 'chat' || props.composer.running || props.life) return ''
  for (let i = props.msgs.length - 1; i >= 0; i--) {
    if (props.msgs[i].kind === 'agent') return props.msgs[i].id
    if (props.msgs[i].kind === 'user') return ''
  }
  return ''
})

// 任务在跑、但模型还没给出任何可见内容时（刚发送、工具结果刚回来、思考刚结束），显示「思考中」占位
const waiting = computed(() => {
  if ((props.view !== 'chat' && !props.life) || !props.composer.running) return false
  const list = props.msgs
  const last = list.at(-1)
  if (!last) return false
  if (last.kind === 'user' || last.kind === 'life-start') return true
  if (last.kind === 'thinking') return !last.streaming
  if (last.kind === 'chip') {
    // 同一批并行调用里还有没完成的，就不算在等模型
    for (let i = list.length - 1; i >= 0 && list[i].kind === 'chip'; i--) {
      const step = list[i].step
      if (!step || step.status === 'running' || step.status === 'wait') return false
    }
    return true
  }
  return false
})

watch([() => props.msgs, waiting, () => props.queued.length, () => props.channel.length, busyCount, () => props.life?.id], () => {
  if (!props.life && previousScroll != null) {
    const top = previousScroll
    previousScroll = undefined
    nextTick(() => { if (scroller.value) scroller.value.scrollTop = top })
    return
  }
  if (props.view !== 'chat' && !props.life) return
  // 展开原话或往上翻时，避免新到的回复把正在阅读的内容推走。
  const current = scroller.value
  if (props.life && current && current.querySelector('.m-life-start')
    && current.scrollHeight - current.scrollTop - current.clientHeight > 80
    && props.msgs.at(-1)?.kind !== 'user') return
  nextTick(() => {
    const el = scroller.value
    if (el) el.scrollTop = el.scrollHeight
  })
}, { deep: true })

watch(() => props.msgs, (list, previous) => {
  const el = scroller.value
  if (!props.weixinHistory || !el || !list.length) return
  // 只在底部跟随新消息，向上翻看时保留阅读位置。
  if (previous.length && el.scrollHeight - el.scrollTop - el.clientHeight > 64) return
  nextTick(() => { el.scrollTop = el.scrollHeight })
})

defineExpose({
  focus: () => composerRef.value?.focus(),
  append: (text) => composerRef.value?.append(text),
  fill: (text) => composerRef.value?.fill(text),
  attach: (item) => composerRef.value?.attach(item)
})
</script>

<template>
  <section class="stage" :data-view="view">
    <header class="head">
      <button v-if="sideClosed" class="ib" title="展开侧栏" aria-label="展开侧栏" @click="emit('open-side')">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/></svg>
      </button>
      <EncoLogo v-if="view === 'home' && sideClosed" />
      <span v-else class="ttl">{{ title }}</span>
      <span v-if="team && view !== 'home'" class="gc-members" :title="participants.map((p) => p.name).join('、')">
        <span class="gc-stack">
          <ModelAvatar v-for="p in participants.slice(0, 5)" :key="p.id" :model="p.model" :name="p.name" :size="22" />
        </span>
        <span class="gc-count">{{ participants.length }} 位{{ busyCount ? ` · ${busyCount} 位在忙` : '' }}</span>
      </span>
      <span class="grow"></span>
      <button v-if="view === 'home'" class="ghost home-checkin" :disabled="composer.busy" @click="emit('growth', 'checkin')">
        <GrowthIcon name="review" />本周打卡
      </button>
      <button v-if="view === 'history' && !life" class="ghost" :disabled="composer.busy" title="基于此对话开启新对话" @click="emit('fork')">引用到新对话</button>
      <PhoneShare v-if="view === 'chat' && conversationId && !life" :key="conversationId" :context="conversationId"
        :disabled="composer.running || composer.phoneBusy || composer.busy" />
      <button v-if="(!life || traceOpen) && (view === 'chat' || traceAvailable)" class="ghost trace-toggle" :aria-expanded="traceOpen" :class="{ on: traceOpen }" @click="emit('toggle-trace')">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 12h10M4 18h6"/></svg>
        {{ view === 'chat' ? '执行轨迹' : '团队回看' }}
      </button>
    </header>

    <div v-if="view !== 'home'" ref="scroller" v-page-motion="composer.historyId || 'live'" class="scroll">
      <div class="thread" :class="{ 'thread-group': team }">
        <div v-if="view === 'history' && historyError" class="side-err">
          <span>{{ historyError }}</span>
          <button class="link" @click="emit('history-retry')">重试</button>
        </div>
        <GroupThread
          v-if="team"
          :msgs="msgs"
          :channel="channel"
          :agents="agents"
          :lead-model="leadModel"
          :waiting="waiting"
          :queued="queued"
          :readonly="view === 'history'"
          @decide="(id, ok) => emit('decide', id, ok)"
          @answer="(id, answers) => emit('answer', id, answers)"
          @send-now="id => emit('send-now', id)"
          @reply="name => composerRef?.fill(`@${name} `)" />
        <TransitionGroup v-else name="msg">
          <MessageItem
            v-for="m in displayMsgs"
            :key="m.id"
            :msg="m"
            :can-retry="m.id === retryId"
            :can-edit="view === 'chat' && !composer.running && !life"
            :can-open-life="!composer.running && !composer.busy && !composer.phoneBusy && !life && !queued.length && Boolean(composer.historyId || conversationId)"
            @open-life="openLife"
            @edit="text => emit('edit', m.id, text)"
            @retry="emit('retry', m.id)"
            @decide="(id, ok) => emit('decide', id, ok)"
            @answer="(id, answers) => emit('answer', id, answers)" />
        </TransitionGroup>
        <div v-if="waiting && !team" class="think-live" role="status"><ToolIcon name="thinking" />{{ scene && life.start ? scene.waiting : '思考中' }}…</div>
        <div v-if="suggestions.length" class="life-prompts" aria-label="追问建议">
          <button v-for="p in suggestions" :key="p" @click="composerRef?.append(p)">{{ p }}</button>
        </div>
        <div v-for="q in team || life ? [] : queued" :key="q.id" class="m m-user m-queued">
          <div class="msg-u q" tabindex="0">
            <span class="q-text">{{ q.text }}</span>
            <span class="q-act">
              <span class="q-tag">排队中</span>
              <button class="q-btn" @click="emit('send-now', q.id)">立即发送</button>
            </span>
          </div>
        </div>
        <div v-if="view === 'history' && historyLoading && !msgs.length" class="none">正在读取消息…</div>
        <button v-if="view === 'history' && historyHasMore" class="more-btn" :disabled="historyLoading" @click="emit('history-more')">
          {{ historyLoading ? '正在加载…' : '加载后续消息' }}
        </button>
      </div>
    </div>

    <div class="dock">
      <div v-if="view === 'home'" class="home-intro">
        <div>
          <p class="home-date">{{ intro.date }}</p>
          <h1 class="hero">{{ intro.title }}</h1>
          <p class="home-sub">{{ intro.subtitle }}</p>
        </div>
        <TrailScene />
      </div>
      <!-- 手机发来的任务正在执行：会话被占用，说明这段时间不能在这里发消息 -->
      <div v-if="composer.phoneBusy" class="phone-busy" role="status">
        <i class="relay-dot wait"></i>
        <span>正在处理手机发来的任务，结束后可以继续在这里对话。</span>
        <button class="link" @click="emit('open-relay')">查看进度</button>
      </div>
      <div v-if="life" class="life-status" role="status">
        <span><i aria-hidden="true"></i>{{ life.title }}</span>
        <button :disabled="composer.running" @click="emit('close-life')">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 5-6 6 6 6M3 11h11q7 0 7 8"/></svg>
          {{ life.historyId ? '返回历史对话' : '回到日常对话' }}
        </button>
      </div>
      <Composer
        :simulating="Boolean(life)"
        :life-placeholder="scene?.placeholder"
        :key="composer.historyId ?? 'live'"
        ref="composerRef"
        v-bind="composer"
        :group="team"
        @send="text => emit('send', text)"
        @stop="emit('stop')"
        @update:mode="value => emit('update:mode', value)"
        @update:effort="value => emit('update:effort', value)"
        @select-workspace="path => emit('select-workspace', path)" />
      <div v-if="view === 'home' && !team" class="home-tools">
        <button v-for="[icon, label, hint, prompt] in SUGGESTIONS" :key="icon" @click="composerRef?.append(prompt)">
          <GrowthIcon :name="icon" />
          <span>{{ label }}<small>{{ hint }}</small></span>
        </button>
      </div>
      <div v-else-if="team" class="chips">
        <button v-for="s in TEAM_SUGGESTIONS" :key="s" @click="composerRef?.append(s)">{{ s }}</button>
      </div>
      <div v-if="view === 'home'" class="home-links">
        <button @click="emit('growth', 'records')">查看成长档案</button>
        <span aria-hidden="true">·</span>
        <button @click="emit('growth', 'material')">从材料整理经历</button>
      </div>
    </div>

  </section>
</template>
