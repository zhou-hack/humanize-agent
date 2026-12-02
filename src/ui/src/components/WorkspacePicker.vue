<script setup>
import { ref, watch } from 'vue'
import { getDirectories, pickDirectory } from '../api'

const props = defineProps({
  open: Boolean,
  workspaces: { type: Array, default: () => [] },
  current: { type: String, default: '' }
})
const emit = defineEmits(['select', 'close'])

const mode = ref('list')
const path = ref('')
const parent = ref(null)
const directories = ref([])
const loading = ref(false)
const picking = ref(false)
const error = ref('')
let request = 0

watch(() => props.open, (open) => {
  if (open) mode.value = 'list'
})

async function pickOther() {
  if (picking.value) return
  picking.value = true
  try {
    const { path: picked } = await pickDirectory()
    if (picked) emit('select', picked)
  } catch {
    // 系统对话框不可用时，退回页面内的目录浏览
    await browse(props.current)
  } finally {
    picking.value = false
  }
}

async function browse(target) {
  const id = ++request
  mode.value = 'browse'
  loading.value = true
  error.value = ''
  try {
    const data = await getDirectories(target)
    if (id !== request) return
    path.value = data.path
    parent.value = data.parent
    directories.value = data.directories
  } catch (err) {
    if (id === request) error.value = err.message
  } finally {
    if (id === request) loading.value = false
  }
}
</script>

<template>
  <div class="wsp">
    <template v-if="mode === 'list'">
      <button
        v-for="item in workspaces"
        :key="item.path"
        class="opt"
        :class="{ on: item.path === current }"
        @click="emit('select', item.path)">
        <svg class="lead" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>
        <span class="opt-main">
          <span class="nm">{{ item.name }}<i v-if="item.isDefault" class="tag">默认</i></span>
          <span class="path">{{ item.path }}</span>
        </span>
        <svg class="ck" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5 9-10"/></svg>
      </button>
      <div class="sep"></div>
      <button class="opt" :disabled="picking" @click="pickOther">
        <svg class="lead" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"><path d="M12 5v14M5 12h14"/></svg>
        <span class="opt-main"><span class="nm">{{ picking ? '请在系统对话框中选择…' : '选择其他文件夹…' }}</span></span>
      </button>
    </template>

    <template v-else>
      <div class="crumb">
        <button class="ib sm" :disabled="!parent || loading" title="上一级" @click="browse(parent)">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="m15 6-6 6 6 6"/></svg>
        </button>
        <span class="crumb-path" :title="path">{{ path }}</span>
      </div>
      <div class="dirs">
        <div v-if="loading" class="hint">正在读取目录…</div>
        <div v-else-if="error" class="hint err">{{ error }}</div>
        <div v-else-if="!directories.length" class="hint">此目录没有可进入的子文件夹</div>
        <template v-else>
          <button v-for="dir in directories" :key="dir.path" class="dir" @click="browse(dir.path)">
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>
            <span>{{ dir.name }}</span>
          </button>
        </template>
      </div>
      <div class="foot">
        <button class="btn" @click="mode = 'list'">返回</button>
        <button class="btn pri" :disabled="!path || loading" @click="emit('select', path)">选择此目录</button>
      </div>
    </template>
  </div>
</template>
