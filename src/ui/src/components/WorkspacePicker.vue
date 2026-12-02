<script setup>
// 仅在系统文件夹对话框不可用时作为兜底：在页面内浏览并选择目录。
import { ref, watch } from 'vue'
import { getDirectories } from '../api'

const props = defineProps({
  open: Boolean,
  current: { type: String, default: '' }
})
const emit = defineEmits(['select', 'close'])

const path = ref('')
const parent = ref(null)
const directories = ref([])
const loading = ref(false)
const error = ref('')
let request = 0

watch(() => props.open, (open) => {
  if (open) browse(props.current)
}, { immediate: true })

async function browse(target) {
  const id = ++request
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
      <button class="btn" @click="emit('close')">取消</button>
      <button class="btn pri" :disabled="!path || loading" @click="emit('select', path)">选择此目录</button>
    </div>
  </div>
</template>
