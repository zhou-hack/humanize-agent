<script setup>
import { onBeforeUnmount, onMounted, ref, watch, nextTick } from 'vue'
import MessageItem from './MessageItem.vue'
import EventCurationPane from './EventCurationPane.vue'
import CetCoachPane from './CetCoachPane.vue'
import PermSwitch from './PermSwitch.vue'
import EffortSlider from './EffortSlider.vue'

const props = defineProps({
  msgs: { type: Array, required: true },
  eventCuration: Boolean,
  cetCoach: Boolean,
  running: Boolean,
  newChatBusy: Boolean,
  collapsed: Boolean,
  effort: { type: String, default: 'high' },
  modelName: { type: String, default: '' },
  mode: { type: String, default: 'workspace' },
  modeBusy: Boolean,
  workspace: { type: String, default: '' }
})
const emit = defineEmits(['send', 'stop', 'decide', 'toggle-bench', 'update:mode', 'update:effort', 'change-workspace'])

const draft = ref('')
const listEl = ref(null)
const inputEl = ref(null)
const clock = ref('')
let clockTimer

function updateClock() {
  clock.value = new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: 'Asia/Shanghai'
  }).format(new Date())
}

onMounted(() => {
  updateClock()
  clockTimer = setInterval(updateClock, 1000)
})
onBeforeUnmount(() => clearInterval(clockTimer))

function resizeInput() {
  const el = inputEl.value
  if (!el) return
  el.style.height = '24px'
  el.style.height = `${Math.min(el.scrollHeight, 96)}px`
  el.style.overflowY = el.scrollHeight > 96 ? 'auto' : 'hidden'
}

watch(draft, () => nextTick(resizeInput))

function send() {
  const text = draft.value.trim()
  if (!text || props.running || props.newChatBusy) return
  emit('send', text)
  draft.value = ''
  scrollToBottom()
}

function onEnter(e) {
  if (e.shiftKey || e.isComposing) return
  e.preventDefault()
  send()
}

function scrollToBottom() {
  nextTick(() => {
    const el = listEl.value
    if (el) el.scrollTop = el.scrollHeight
  })
}

function isNearBottom() {
  const el = listEl.value
  return !el || el.scrollHeight - el.scrollTop - el.clientHeight < 80
}

// 回复流式输出时只在用户本来就停在底部的情况下才跟随滚动，避免把正在往上翻的人拽回底部。
watch(() => props.msgs, () => {
  if (isNearBottom()) scrollToBottom()
}, { deep: true })

function isLastOfGroup(i) {
  const m = props.msgs[i]
  if (!m || (m.kind !== 'user' && m.kind !== 'agent')) return false
  const next = props.msgs[i + 1]
  return !next || next.kind !== m.kind
}
</script>

<template>
  <section class="pane">
    <header class="head">
      <span class="dot" :class="{ run: running }" aria-hidden="true"></span>
      <h1><span class="head-section">{{ eventCuration ? '[03]' : cetCoach ? '[04]' : '[01]' }}</span><template v-if="eventCuration">活动策展</template><template v-else-if="cetCoach">四六级冲刺 <em>CET Sprint.</em></template><template v-else>enco <em>校园生活助手.</em></template></h1>
      <span class="head-meta">{{ running ? '● ONLINE' : '○ STANDBY' }}</span>
      <span class="head-meta">MODEL · {{ modelName || 'CONNECTING…' }}</span>
      <span class="head-meta">{{ clock }} GMT+8</span>
      <button
        class="ws"
        :title="running ? '任务运行期间不能切换工作区' : '点击切换工作区'"
        :disabled="running || !workspace"
        @click="emit('change-workspace')">
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M3 7.5h7l2-2h9v13H3z"/></svg>
        <span class="ws-text">{{ workspace || '正在连接工作区' }}</span>
      </button>
      <button class="magnetic" @click="emit('toggle-bench')">{{ collapsed ? '工作台' : '收起' }}</button>
    </header>

    <div class="msgs" ref="listEl">
      <EventCurationPane v-if="eventCuration" />
      <CetCoachPane v-if="cetCoach" />
      <div class="empty" v-if="!msgs.length && !eventCuration && !cetCoach">
        <div class="empty-grid" aria-hidden="true"><i v-for="n in 12" :key="n"></i></div>
        <div class="empty-kicker">(00) — 福州软件职业技术学院 · CAMPUS AGENT</div>
        <div class="empty-title">
          <span>校园大小事</span><span>我来帮你办<i>.</i></span>
        </div>
        <div class="empty-desc">活动策划、事务咨询、资料整理，都可以从下方交给 enco。<span class="empty-arrow">↓</span></div>
      </div>
      <TransitionGroup name="msg">
        <MessageItem
          v-for="(m, i) in msgs"
          :key="m.id"
          :msg="m"
          :is-last="isLastOfGroup(i)"
          @decide="(id, ok) => emit('decide', id, ok)" />
      </TransitionGroup>
      <div v-if="(eventCuration || cetCoach) && running" class="curation-waiting" role="status">
        <span class="curation-waiting-spinner" aria-hidden="true"></span>
        <div>
          <strong>{{ cetCoach ? 'enco 正在分析你的情况' : '正在生成活动方案' }}</strong>
          <span>{{ cetCoach ? '正在匹配训练方式，请稍候…' : '已收到你的回答，Agent 正在整理内容，请稍候…' }}</span>
        </div>
      </div>
    </div>

    <div class="composer-area">
      <div class="composer-permission">
        <PermSwitch
          :mode="mode"
          :disabled="running || newChatBusy || modeBusy"
          @update:mode="m => emit('update:mode', m)" />
      </div>
      <div class="composer" :class="{ running }">
        <div class="composer-toolbar">
          <textarea
            ref="inputEl"
            v-model="draft"
            class="composer-input"
            :placeholder="eventCuration ? '回答上面的问题，开始策划活动…' : cetCoach ? '说说你的级别、时间和当前卡点…' : '给 Agent 发送消息…'"
            rows="1"
            @keydown.enter="onEnter"></textarea>
          <EffortSlider
            :effort="effort"
            :disabled="running || newChatBusy"
            :model-name="modelName"
            @update:effort="value => emit('update:effort', value)" />
          <button
            class="composer-send"
            :class="running ? 'danger' : 'primary'"
            :title="running ? '中止' : '发送'"
            :aria-label="running ? '中止' : '发送'"
            :disabled="newChatBusy || (!running && !draft.trim())"
            @click="running ? emit('stop') : send()">
            <svg v-if="!running" class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M6 11l6-6 6 6"/></svg>
            <svg v-else class="icon" viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="1"/></svg>
            <span v-if="running" class="send-stop-label">STOP</span>
          </button>
        </div>
      </div>
    </div>
  </section>
</template>
