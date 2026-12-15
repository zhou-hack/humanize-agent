<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import ApprovalCard from './ApprovalCard.vue'
import QuestionCard from './QuestionCard.vue'
import ToolIcon from './ToolIcon.vue'
import ModelAvatar from './ModelAvatar.vue'
import LifeEntry from './LifeEntry.vue'
import LifeMark from './LifeMark.vue'
import { lifeModes, lifeSections } from '../life'
import RefCard from './RefCard.vue'
import { parseRefs } from '../convRefs'
import { argSummary, toolLabel } from '../toolSummary'
import { formatMessageTime } from '../time'

const STATUS = { running: '执行中', ok: '成功', err: '失败', wait: '等待', saved: '已记录' }
import { renderMarkdown } from '../markdown'

const props = defineProps({ msg: { type: Object, required: true }, canRetry: Boolean, canEdit: Boolean, canOpenLife: Boolean })
const emit = defineEmits(['decide', 'answer', 'retry', 'edit', 'open-life'])

// 点击自己发出的消息可以改写并重新生成
const editing = ref(false)
const draft = ref('')
const editor = ref(null)
function startEdit() {
  if (!props.canEdit || editing.value) return
  draft.value = props.msg.text
  editing.value = true
  nextTick(() => {
    const el = editor.value
    if (!el) return
    el.focus()
    el.setSelectionRange(el.value.length, el.value.length)
    autoSize()
  })
}
function autoSize() {
  const el = editor.value
  if (!el) return
  el.style.height = 'auto'
  el.style.height = `${el.scrollHeight}px`
}
function submitEdit() {
  const text = draft.value.trim()
  if (!text) return
  editing.value = false
  emit('edit', text)
}
function onEditKey(event) {
  if (event.key === 'Escape') editing.value = false
  else if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault()
    submitEdit()
  }
}
watch(() => props.canEdit, (value) => { if (!value) editing.value = false })
const timeText = computed(() => formatMessageTime(props.msg.at))

const copied = ref(false)
const calls = computed(() => props.msg.group ?? [props.msg])
const count = computed(() => calls.value.length)
// 合并卡片的整体状态：有等待/进行中/失败的优先显示
const status = computed(() => {
  const all = calls.value.map(m => m.step?.status)
  for (const s of ['wait', 'running', 'err']) if (all.includes(s)) return s
  return props.msg.step?.status
})
const userParts = computed(() => props.msg.kind === 'user' ? parseRefs(props.msg.text) : { refs: [], body: '' })
const sections = computed(() => lifeSections(props.msg.lifeMode, props.msg.text))
const agentHtml = computed(() => props.msg.kind === 'agent' ? renderMarkdown(props.msg.text) : '')
const thinkOpen = ref(Boolean(props.msg.streaming))
watch(() => props.msg.streaming, (streaming) => { thinkOpen.value = Boolean(streaming) })

function copyText(text) {
  navigator.clipboard.writeText(text).then(() => {
    copied.value = true
    setTimeout(() => { copied.value = false }, 1500)
  })
}
</script>

<template>
  <div class="m" :class="`m-${msg.kind}`">
    <div v-if="msg.kind === 'user' && editing" class="msg-edit">
      <textarea ref="editor" v-model="draft" rows="1" @input="autoSize" @keydown="onEditKey"></textarea>
      <div class="edit-act">
        <button class="btn" @click="editing = false">取消</button>
        <button class="btn pri" :disabled="!draft.trim()" @click="submitEdit">重新生成</button>
      </div>
    </div>
    <template v-else-if="msg.kind === 'user'">
    <div
      class="msg-u"
      :class="{ editable: canEdit }"
      :title="canEdit ? '点击修改并重新生成' : undefined"
      @click="startEdit">
      <div v-if="userParts.refs.length" class="rcards"><RefCard v-for="(r, i) in userParts.refs" :key="i" :item="r" /></div>
      <template v-if="userParts.refs.length">{{ userParts.body }}</template>
      <template v-else>{{ msg.text }}</template>
    </div>
    <div class="msg-tools">
      <span v-if="timeText" class="msg-time">{{ timeText }}</span>
      <button class="tool-btn" title="复制" aria-label="复制" @click="copyText(msg.text)">
        <svg v-if="!copied" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
        <svg v-else viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="var(--ok)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
      </button>
    </div>
    </template>

    <div v-else-if="msg.kind === 'agent'" class="msg-a" :class="{ 'life-reply': msg.lifeMode }">
      <div v-if="msg.model || msg.agentName" class="msg-who">
        <LifeMark v-if="msg.lifeMode" :mode="msg.lifeMode" />
        <ModelAvatar v-else :model="msg.model" :name="msg.agentName" :size="26" />
        <span class="nm">{{ msg.agentName || msg.model }}</span>
        <span v-if="!msg.agentName || msg.lifeMode" class="ai-tag">AI</span>
        <span v-if="msg.lifeMode" class="ai-tag rewind-tag">{{ lifeModes[msg.lifeMode].tag }}</span>
        <span v-if="timeText" class="tm">{{ timeText }}</span>
      </div>
      <div v-if="sections.length" class="life-views" :class="msg.lifeMode">
        <section v-for="(part, index) in sections" :key="index" :class="part.kind">
          <h4><LifeMark v-if="msg.lifeMode === 'roundtable'" :mode="part.kind" />{{ part.title }}</h4>
          <div class="markdown" v-html="renderMarkdown(part.text)"></div>
        </section>
      </div>
      <div v-else class="markdown" v-html="agentHtml"></div>
      <div v-if="!msg.streaming" class="msg-tools">
        <button class="tool-btn" title="复制" aria-label="复制" @click="copyText(msg.text)">
          <svg v-if="!copied" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
          <svg v-else viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="var(--ok)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
        </button>
        <button v-if="canRetry" class="tool-btn" title="重试" aria-label="重试" @click="emit('retry')">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7"/><path d="M3 4v5h5"/></svg>
        </button>
        <span v-if="timeText && !msg.model && !msg.agentName" class="msg-time">{{ timeText }}</span>
      </div>
    </div>

    <LifeEntry v-else-if="msg.kind === 'life'" :offer="msg.offer" :disabled="!canOpenLife"
      @open="emit('open-life', msg.offer)" />
    <LifeEntry v-else-if="msg.kind === 'life-start'" :offer="msg.session" active />
    <details v-else-if="msg.kind === 'chip' && msg.step" class="call" :class="status">
      <summary>
        <ToolIcon :name="msg.tool" />
        <span class="call-name" :title="msg.tool">{{ toolLabel(msg.tool) }}</span>
        <span class="call-arg">{{ msg.label ?? argSummary(msg.step.args) }}</span>
        <span v-if="count > 1" class="call-count">×{{ count }}</span>
        <span class="st" :class="status">{{ STATUS[status] }}</span>
      </summary>
      <div class="call-body">
        <template v-for="(item, i) in calls" :key="item.id">
          <template v-if="item.step.args != null">
            <div class="lbl">{{ count > 1 ? `第 ${i + 1} 次 · 输入` : '输入' }}</div>
            <pre>{{ JSON.stringify(item.step.args, null, 2) }}</pre>
          </template>
          <template v-if="item.step.output">
            <div class="lbl">输出</div>
            <pre>{{ item.step.output }}</pre>
          </template>
        </template>
      </div>
    </details>

    <div v-else-if="msg.kind === 'chip'" class="step-chip"><ToolIcon :name="msg.tool" />{{ msg.text }}</div>

    <details v-else-if="msg.kind === 'thinking'" class="think" :class="{ live: msg.streaming }" :open="thinkOpen" @toggle="thinkOpen = $event.target.open">
      <summary><ToolIcon name="thinking" />{{ msg.streaming ? '思考中…' : '思考过程' }}</summary>
      <div class="think-body">{{ msg.text }}</div>
    </details>

    <ApprovalCard
      v-else-if="msg.kind === 'approval'"
      :msg="msg"
      @decide="approved => emit('decide', msg.callId, approved)" />

    <QuestionCard
      v-else-if="msg.kind === 'question'"
      :msg="msg"
      @answer="answers => emit('answer', msg.callId, answers)"
      @dismiss="emit('answer', msg.callId, null)" />

    <div v-else class="msg-sys">
      {{ msg.text }}
      <pre v-if="msg.detail" class="sys-detail">{{ msg.detail }}</pre>
    </div>
  </div>
</template>
