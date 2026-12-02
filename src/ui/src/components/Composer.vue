<script setup>
import { computed, ref, watch } from 'vue'
import Popover from './Popover.vue'
import WorkspacePicker from './WorkspacePicker.vue'
import EffortPopover from './EffortPopover.vue'
import { baseName } from '../composables/useHistory'
import { effortLabel } from '../effort'
import { pickDirectory } from '../api'

const props = defineProps({
  running: Boolean,
  busy: Boolean,
  mode: { type: String, default: 'workspace' },
  modeBusy: Boolean,
  workspace: { type: String, default: '' },
  effort: { type: String, default: 'high' },
  modelName: { type: String, default: '' },
  speed: { type: Number, default: null }
})
const emit = defineEmits(['send', 'stop', 'update:mode', 'update:effort', 'select-workspace'])

const draft = ref('')
const input = ref(null)
const openPop = ref(null)
const picking = ref(false)
const locked = computed(() => props.running || props.busy)
const canSend = computed(() => !locked.value && draft.value.trim().length > 0)
const modeLabel = computed(() => props.mode === 'workspace' ? '工作区' : '审批')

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
  emit('send', draft.value.trim())
  draft.value = ''
}
function onEnter(event) {
  if (event.shiftKey || event.isComposing) return
  event.preventDefault()
  submit()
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
  fill(text) {
    draft.value = text
    input.value?.focus()
  },
  focus: () => input.value?.focus()
})
</script>

<template>
  <div class="box">
    <textarea
      ref="input"
      v-model="draft"
      class="box-input"
      placeholder="描述任务…"
      rows="2"
      @keydown.enter="onEnter"></textarea>

    <div class="bar">
      <Popover :open="openPop === 'ws'" align="left" width="340px" @close="close('ws')">
        <template #trigger>
          <button class="chip" :class="{ open: openPop === 'ws' || picking }" :disabled="locked || picking" :title="workspace" @click="chooseWorkspace">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>
            <b class="chip-ws">{{ baseName(workspace) || '工作区' }}</b>
            <svg class="chev" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"><path d="m6 9 6 6 6-6"/></svg>
          </button>
        </template>
        <WorkspacePicker :open="openPop === 'ws'" :current="workspace" @select="pickWorkspace" @close="close('ws')" />
      </Popover>

      <Popover :open="openPop === 'perm'" align="left" width="320px" @close="close('perm')">
        <template #trigger>
          <button class="chip" :class="{ open: openPop === 'perm' }" :disabled="locked || modeBusy" @click="toggle('perm')">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3 4 6v6c0 4.5 3.2 7.8 8 9 4.8-1.2 8-4.5 8-9V6z"/></svg>
            <b>{{ modeLabel }}</b>
            <svg class="chev" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"><path d="m6 9 6 6 6-6"/></svg>
          </button>
        </template>
        <div class="wsp">
          <button v-for="item in MODES" :key="item.id" class="opt" :class="{ on: item.id === mode }" @click="pickMode(item.id)">
            <span class="opt-main">
              <span class="nm">{{ item.label }}</span>
              <span class="desc">{{ item.desc }}</span>
            </span>
            <svg class="ck" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5 9-10"/></svg>
          </button>
        </div>
      </Popover>

      <span class="grow"></span>
      <span v-if="modelName" class="model">{{ modelName }}</span>
      <span v-if="speed" class="model speed" title="最近一次生成速度">{{ speed }} token/s</span>

      <Popover :open="openPop === 'eff'" align="right" width="300px" @close="close('eff')">
        <template #trigger>
          <button class="chip" :class="{ open: openPop === 'eff', ultra: effort === 'ultra' }" :disabled="locked" @click="toggle('eff')">
            推理强度 <b>{{ effortLabel(effort) }}</b>
            <svg class="chev" width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6"><path d="m6 9 6 6 6-6"/></svg>
          </button>
        </template>
        <EffortPopover
          :effort="effort"
          :model-name="modelName"
          :open="openPop === 'eff'"
          @update:effort="value => emit('update:effort', value)" />
      </Popover>

      <button
        class="send"
        :class="{ stop: running }"
        :title="running ? '中止' : '发送'"
        :aria-label="running ? '中止' : '发送'"
        :disabled="busy || (!running && !canSend)"
        @click="running ? emit('stop') : submit()">
        <svg v-if="!running" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M6 11l6-6 6 6"/></svg>
        <svg v-else width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><rect x="5" y="5" width="14" height="14" rx="2"/></svg>
      </button>
    </div>
  </div>
</template>
