<script setup>
import { computed, ref, watch } from 'vue'
import ModelAvatar from './ModelAvatar.vue'
import TraceStep from './TraceStep.vue'

const props = defineProps({
  steps: { type: Array, required: true },
  status: { type: String, required: true },
  tokens: { type: Number, required: true },
  /** 团队成员：[{ id, role, model, task, status, usage, timeline }] */
  agents: { type: Array, default: () => [] },
  /** 主管的模型名，用于页签上的头像 */
  leadModel: { type: String, default: '' },
  /** 频道消息（含私聊）：[{ id, from, to, kind, content, tainted, createdAt, private? }] */
  channel: { type: Array, default: () => [] },
  /** 只读回看历史会话的团队运行：没有主管页签，打开时落在第一个成员上。 */
  readonly: Boolean
})
const emit = defineEmits(['close'])

const STATUS = {
  queued: '排队中', running: '运行中', waiting: '等主管回复', paused: '已暂停',
  done: '已交付', blocked: '卡住', cancelled: '已终止', failed: '失败'
}
const KIND = { task: '任务', report: '交付', ask: '求助', chat: '', system: '系统' }

const active = ref(props.readonly ? '' : 'lead')
const tabs = computed(() => [
  ...(props.readonly ? [] : [{ id: 'lead', label: '主管', model: props.leadModel, count: props.steps.length }]),
  ...props.agents.map((agent) => ({
    id: agent.id,
    label: agent.role,
    model: agent.model,
    count: agent.timeline.filter((entry) => entry.kind === 'step').length
  })),
  ...(props.channel.length ? [{ id: 'channel', label: '频道', model: '', count: props.channel.length }] : [])
])
const member = computed(() => props.agents.find((agent) => agent.id === active.value) ?? null)
const roleOf = (id) => {
  if (id === 'user') return '你'
  if (id === 'lead') return '主管'
  return props.agents.find((agent) => agent.id === id)?.role ?? id
}
const toLabel = (to) => (to === 'all' ? '所有人' : to.map(roleOf).join('、'))
// 选中的成员不在了（任务重开、成员被清空、换了历史会话）时回退到主管；只读回看时回退到第一个页签
watch(tabs, (list) => {
  if (!list.some((tab) => tab.id === active.value)) active.value = props.readonly ? list[0]?.id ?? '' : 'lead'
}, { immediate: true })
</script>

<template>
  <div class="trace-in">
    <div class="th">
      {{ readonly ? '团队回看' : '执行轨迹' }}<span class="grow"></span>
      <button class="ib" title="关闭" aria-label="关闭" @click="emit('close')">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>
      </button>
    </div>
    <div v-if="agents.length" class="ttabs" role="tablist" aria-label="Agent">
      <button
        v-for="tab in tabs"
        :key="tab.id"
        class="ttab"
        :class="{ on: tab.id === active }"
        role="tab"
        :aria-selected="tab.id === active"
        @click="active = tab.id">
        <ModelAvatar v-if="tab.id !== 'channel'" :model="tab.model" :name="tab.label" :size="18" />
        {{ tab.label }}<i>{{ tab.count }}</i>
      </button>
    </div>

    <template v-if="active === 'channel'">
      <div class="stat">
        <span>消息 <b>{{ channel.length }}</b></span>
        <span>私聊 <b>{{ channel.filter((m) => m.private).length }}</b></span>
      </div>
      <div class="trace-body">
        <article v-for="m in channel" :key="m.id" class="cmsg" :class="`cmsg-${m.from}`">
          <header>
            <b>{{ roleOf(m.from) }}</b>
            <span class="to">→ {{ toLabel(m.to) }}</span>
            <span v-if="m.private" class="lock" title="私聊：只有接收方、主管和你能看到">私聊</span>
            <span v-if="KIND[m.kind]" class="kind">{{ KIND[m.kind] }}</span>
            <span v-if="m.tainted" class="tn" title="发送方接触过不可信内容">不可信</span>
          </header>
          <div class="body">{{ m.content }}</div>
        </article>
      </div>
    </template>

    <template v-else-if="member">
      <div class="twho">
        <ModelAvatar :model="member.model" :name="member.role" :size="24" />
        <b>{{ member.role }}</b>
        <span class="ai-tag">AI</span>
        <span>{{ member.model || '—' }}</span>
      </div>
      <div class="stat">
        <span>状态 <b>{{ STATUS[member.status] ?? member.status }}</b></span>
        <span><b>{{ member.usage.inputTokens + member.usage.outputTokens }}</b> tokens</span>
      </div>
      <div class="trace-body">
        <div v-if="member.task" class="tmeta">
          <span>任务</span>
          <div class="task">{{ member.task }}</div>
        </div>
        <div v-if="!member.timeline.length" class="none">成员还没有执行任何步骤</div>
        <template v-for="entry in member.timeline" :key="entry.id">
          <details v-if="entry.kind === 'thinking'" class="think tentry">
            <summary>思考过程</summary>
            <div class="think-body">{{ entry.text }}</div>
          </details>
          <div v-else-if="entry.kind === 'text'" class="ttext">{{ entry.text }}</div>
          <div v-else-if="entry.kind === 'alert'" class="tnote tnote-alert" role="status">⚠ {{ entry.text }}</div>
          <div v-else-if="entry.kind === 'intervention'" class="tnote tnote-lead" role="status">主管介入 {{ entry.text }}</div>
          <div v-else-if="entry.kind === 'review'" class="tnote tnote-review" role="status">主管评价：{{ entry.text }}</div>
          <TraceStep v-else :step="entry.step" />
        </template>
      </div>
    </template>

    <template v-else-if="!readonly">
      <div class="stat">
        <span>状态 <b>{{ status }}</b></span>
        <span>步骤 <b>{{ steps.length }}</b></span>
        <span><b>{{ tokens }}</b> tokens</span>
      </div>
      <div class="trace-body">
        <div v-if="!steps.length" class="none">还没有执行任何步骤</div>
        <TransitionGroup name="step">
          <TraceStep v-for="s in steps" :key="s.id" :step="s" />
        </TransitionGroup>
      </div>
    </template>
  </div>
</template>
