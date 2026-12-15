<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import RefCard from './RefCard.vue'
import ToolIcon from './ToolIcon.vue'
import ModelAvatar from './ModelAvatar.vue'
import { composeRefText } from '../convRefs'
import { findMention, mentionItems } from '../mentions'
import Popover from './Popover.vue'
import WorkspacePicker from './WorkspacePicker.vue'
import EffortPopover from './EffortPopover.vue'
import { baseName } from '../composables/useHistory'
import { effortLabel } from '../effort'
import { pickDirectory } from '../api'

const props = defineProps({
  historyId: String,
  simulating: Boolean,
  lifePlaceholder: String,
  running: Boolean,
  busy: Boolean,
  mode: { type: String, default: 'workspace' },
  modeBusy: Boolean,
  workspace: { type: String, default: '' },
  effort: { type: String, default: 'high' },
  modelName: { type: String, default: '' },
  speed: { type: Number, default: null },
  /** 供 @ 引用的历史对话：[{ id, title }] */
  conversations: { type: Array, default: () => [] },
  /** 预留：可被 @ 引用的技能 [{ name, desc }] 与 MCP 服务 [{ id, name?, desc? }] */
  skills: { type: Array, default: () => [] },
  mcpServers: { type: Array, default: () => [] },
  /** 多 Agent 模式下仍在运行的成员角色名；运行中发消息时以 @ 开头的会直接进频道 */
  members: { type: Array, default: () => [] },
  /** 群聊（多 Agent 模式）：运行中有成员在干活时，发出的消息都进频道，没有 @ 就是发给所有人 */
  group: Boolean,
  /** 手机发来的任务正在执行：会话被占用，这段时间不能发消息 */
  phoneBusy: Boolean
})
const emit = defineEmits(['send', 'stop', 'update:mode', 'update:effort', 'select-workspace'])

const draft = ref('')
const input = ref(null)
const openPop = ref(null)
const picking = ref(false)
const refs = ref([])
const mention = ref(null)
const activeIdx = ref(0)
let ordinaryDraft
watch(() => props.simulating, active => {
  if (active) ordinaryDraft = { text: draft.value, refs: refs.value }
  draft.value = active ? '' : ordinaryDraft?.text ?? ''
  refs.value = active ? [] : ordinaryDraft?.refs ?? []
  mention.value = null
  openPop.value = null
  nextTick(() => input.value?.focus())
})
const items = computed(() => mention.value ? mentionItems(mention.value.query, props.conversations, { skills: props.skills, mcpServers: props.mcpServers, members: props.members }) : [])
// 手机任务执行时会话被占用：和工作区、权限按钮一样，这段时间都不能操作
const locked = computed(() => props.running || props.busy || props.phoneBusy)
const canSend = computed(() => !props.busy && !props.phoneBusy && draft.value.trim().length > 0)
const modeLabel = computed(() => props.mode === 'workspace' ? '工作区' : '审批')
// 运行中且有成员：@ 开头的消息直接进频道，不排队；挂了引用卡片时整条消息会排在引用行之后，不会进频道
const toChannel = computed(() => props.running && props.members.length > 0 && !refs.value.length
  && (props.group || draft.value.trim().startsWith('@')))
const placeholder = computed(() => {
  if (props.simulating) return props.lifePlaceholder || '说说你的想法…'
  if (props.phoneBusy) return '正在处理手机发来的任务，结束后才能在这里发消息…'
  if (props.historyId) return '继续这条对话…'
  if (props.group) {
    return props.running && props.members.length
      ? '在群里说点什么…  @成员名 单独发给他，不 @ 发给所有人'
      : '向团队描述任务…，输入 @ 引用模块或历史对话'
  }
  return props.running && props.members.length ? '描述任务…，运行中输入 @成员名 内容 直接发到频道' : '聊聊近况，输入 @ 引用对话或工具…'
})
const sendTitle = computed(() => {
  if (props.phoneBusy) return '正在处理手机发来的任务，请稍候'
  return toChannel.value ? '发到频道' : props.running ? '加入队列' : '发送'
})

const MODES = [
  { id: 'workspace', label: '工作区', desc: '文件工具与只读命令直接执行；白名单外命令先经自动安全审核' },
  { id: 'approval', label: '审批', desc: '继承工作区能力；审核判定危险的 shell 命令需要你批准后才执行' }
]

watch(locked, (value) => {
  if (value) openPop.value = null
})

function toggle(name) {
  if (locked.value) return
  openPop.value = openPop.value === name ? null : name
}
function close(name) {
  if (openPop.value === name) openPop.value = null
}

function submit() {
  if (!canSend.value) return
  emit('send', composeRefText(refs.value, draft.value))
  // 切换成功会挂载实时输入框，失败则保留历史页的文字和引用。
  if (props.historyId && !props.simulating) return
  draft.value = ''
  refs.value = []
  mention.value = null
}
function onEnter(event) {
  if (event.shiftKey || event.isComposing) return
  event.preventDefault()
  submit()
}

const refKey = (r) => `${r.kind}:${r.id ?? r.name ?? r.tool}`
function addRef(item) {
  const ref = item.kind === 'conversation' ? { kind: 'conversation', id: item.id, title: item.title }
    : item.kind === 'skill' ? { kind: 'skill', name: item.name }
    : item.kind === 'mcp' ? { kind: 'mcp', id: item.id }
    : { kind: 'tool', tool: item.tool }
  if (!refs.value.some((r) => refKey(r) === refKey(ref))) refs.value.push(ref)
}

// 输入、移动光标时重新判断是否处于 @ 查询中
function syncMention() {
  const el = input.value
  const found = el && !props.busy && !props.simulating ? findMention(draft.value, el.selectionStart ?? draft.value.length) : null
  if (found?.query !== mention.value?.query || found?.start !== mention.value?.start) activeIdx.value = 0
  mention.value = found
}
function pickMention(item) {
  if (!item || !mention.value) return
  const el = input.value
  const cursor = el?.selectionStart ?? draft.value.length
  const { start } = mention.value
  if (item.kind === 'member') {
    // 成员不是引用：把 @角色名 留在输入框里，后面接着写内容
    const text = `@${item.role} `
    draft.value = draft.value.slice(0, start) + text + draft.value.slice(cursor)
    mention.value = null
    nextTick(() => {
      el?.focus()
      el?.setSelectionRange(start + text.length, start + text.length)
    })
    return
  }
  draft.value = draft.value.slice(0, start) + draft.value.slice(cursor)
  addRef(item)
  mention.value = null
  nextTick(() => {
    el?.focus()
    el?.setSelectionRange(start, start)
  })
}
function onKey(event) {
  if (mention.value && !event.isComposing) {
    const count = items.value.length
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      if (count) activeIdx.value = (activeIdx.value + (event.key === 'ArrowDown' ? 1 : count - 1)) % count
      return
    }
    if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
      event.preventDefault()
      pickMention(items.value[activeIdx.value])
      return
    }
    if (event.key === 'Escape') {
      event.preventDefault()
      mention.value = null
      return
    }
  }
  if (event.key === 'Enter') onEnter(event)
}
function removeRef(index) {
  refs.value.splice(index, 1)
  input.value?.focus()
}
function pickWorkspace(path) {
  openPop.value = null
  if (path !== props.workspace) emit('select-workspace', path)
}
// 直接拉起系统文件夹对话框；不可用时才展开页面内的目录浏览
async function chooseWorkspace() {
  if (locked.value || picking.value) return
  openPop.value = null
  picking.value = true
  try {
    const { path } = await pickDirectory()
    if (path) pickWorkspace(path)
  } catch {
    openPop.value = 'ws'
  } finally {
    picking.value = false
  }
}
function pickMode(id) {
  openPop.value = null
  if (id !== props.mode) emit('update:mode', id)
}

defineExpose({
  hasDraft: () => Boolean(draft.value || refs.value.length),
  attach(item) {
    addRef(item)
    input.value?.focus()
  },
  append(text) {
    draft.value = draft.value ? draft.value + '\n\n' + text : text
    input.value?.focus()
  },
  fill(text) {
    draft.value = text
    input.value?.focus()
  },
  focus: () => input.value?.focus()
})
</script>

<template>
  <div class="box">
    <div v-if="mention" class="mention" role="listbox" aria-label="引用">
      <template v-for="(item, i) in items" :key="item.key">
        <div v-if="i === 0 || items[i - 1].section !== item.section" class="mention-h">{{ item.section }}</div>
        <button
          type="button"
          class="mention-i"
          :class="{ on: i === activeIdx }"
          role="option"
          :aria-selected="i === activeIdx"
          @pointerdown.prevent="pickMention(item)"
          @pointermove="activeIdx = i">
          <ModelAvatar v-if="item.kind === 'member'" :model="item.model" :name="item.role" :size="20" />
          <ToolIcon v-else :name="{ conversation: 'get_conversation', skill: 'read_skill', mcp: 'mcp' }[item.kind] ?? item.tool" />
          <span class="mention-t">{{ item.label }}</span>
          <span v-if="item.desc" class="mention-d">{{ item.desc }}</span>
        </button>
      </template>
      <template v-if="!mention.query && (!skills.length || !mcpServers.length)">
        <div v-if="!skills.length" class="mention-i reserved"><ToolIcon name="read_skill" /><span class="mention-t">技能</span><span class="mention-d">预留，暂未接入</span></div>
        <div v-if="!mcpServers.length" class="mention-i reserved"><ToolIcon name="mcp" /><span class="mention-t">MCP</span><span class="mention-d">预留，暂未接入</span></div>
      </template>
      <div v-if="!items.length && mention.query" class="mention-none">没有匹配的项目</div>
    </div>

    <div v-if="refs.length" class="rcards box-refs">
      <RefCard v-for="(r, i) in refs" :key="refKey(r)" :item="r" removable @remove="removeRef(i)" />
    </div>
    <textarea
      ref="input"
      v-model="draft"
      :maxlength="simulating ? 3000 : undefined"
      :readonly="Boolean(historyId && busy)"
      class="box-input" aria-label="对话内容"
      :placeholder="placeholder"
      rows="2"
      @keydown="onKey"
      @input="syncMention"
      @click="syncMention"
      @keyup.left="syncMention"
      @keyup.right="syncMention"
      @blur="mention = null"></textarea>

    <div class="bar">
      <Popover v-if="!simulating" :open="openPop === 'ws'" align="left" width="340px" @close="close('ws')">
        <template #trigger>
          <button class="chip" :class="{ open: openPop === 'ws' || picking }" :disabled="locked || picking" :title="workspace" @click="chooseWorkspace">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>
            <b class="chip-ws">{{ baseName(workspace) || '工作区' }}</b>
            <svg class="chev" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"><path d="m6 9 6 6 6-6"/></svg>
          </button>
        </template>
        <WorkspacePicker :open="openPop === 'ws'" :current="workspace" @select="pickWorkspace" @close="close('ws')" />
      </Popover>

      <Popover v-if="!simulating" :open="openPop === 'perm'" align="left" width="190px" @close="close('perm')">
        <template #trigger>
          <button class="chip" :class="{ open: openPop === 'perm' }" :disabled="locked || modeBusy" @click="toggle('perm')">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 4 6v6c0 4.5 3.2 7.8 8 9 4.8-1.2 8-4.5 8-9V6z"/></svg>
            <b>{{ modeLabel }}</b>
            <svg class="chev" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"><path d="m6 9 6 6 6-6"/></svg>
          </button>
        </template>
        <div class="wsp">
          <button v-for="item in MODES" :title="item.desc" :key="item.id" class="opt" :class="{ on: item.id === mode }" @click="pickMode(item.id)">
            <span class="opt-main">
              <span class="nm">{{ item.label }}</span>
            </span>
            <svg class="ck" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5 9-10"/></svg>
          </button>
        </div>
      </Popover>

      <span v-if="simulating" class="life-note">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><circle cx="12" cy="12" r="9" stroke-dasharray="3 3.28"/><path d="M12 7v5l3 2"/></svg>
        临时交流，退出后不保留回复
      </span>
      <span class="grow"></span>
      <span v-if="modelName && !simulating" class="model">{{ modelName }}</span>
      <span v-if="speed && !simulating" class="model speed" title="最近一次生成速度">{{ speed }} token/s</span>

      <Popover v-if="!simulating" :open="openPop === 'eff'" align="right" width="300px" @close="close('eff')">
        <template #trigger>
          <button class="chip" :class="{ open: openPop === 'eff', ultra: effort === 'ultra' }" :aria-label="'推理强度：' + effortLabel(effort)" :disabled="locked" @click="toggle('eff')">
            <span class="eff-label">推理强度</span><b>{{ effortLabel(effort) }}</b>
            <svg class="chev" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"><path d="m6 9 6 6 6-6"/></svg>
          </button>
        </template>
        <EffortPopover
          :effort="effort"
          :open="openPop === 'eff'"
          @update:effort="value => emit('update:effort', value)" />
      </Popover>

      <template v-if="running">
        <!-- 任务运行中仍可输入并发送：消息先排队，当前任务结束后自动发出；@ 开头的直接进频道 -->
        <button v-if="!simulating"
          class="send queue"
          :class="{ ready: canSend }"
          :title="sendTitle"
          :aria-label="sendTitle"
          :disabled="!canSend"
          @click="submit()">
          <svg v-if="toChannel" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 11.5a8.4 8.4 0 0 1-9 8.4 8.7 8.7 0 0 1-4-.9L3 20l1.2-4.2a8.3 8.3 0 0 1-1.1-4.3 8.4 8.4 0 0 1 9-8.4 8.4 8.4 0 0 1 9 8.4Z"/></svg>
          <svg v-else width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 12h16M4 18h10"/></svg>
        </button>
        <button class="send stop" title="中止" aria-label="中止" @click="emit('stop')">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="5" y="5" width="14" height="14" rx="2"/></svg>
        </button>
      </template>
      <button v-else class="send" title="发送" aria-label="发送" :disabled="!canSend" @click="submit()">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M6 11l6-6 6 6"/></svg>
      </button>
    </div>
  </div>
</template>
