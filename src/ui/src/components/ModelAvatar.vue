<script setup>
import { ref, watch } from 'vue'

const props = defineProps({
  /** 模型名，如 claude-sonnet-4、deepseek-flash */
  model: { type: String, default: '' },
  /** 头像旁的显示名；缺省用模型名 */
  name: { type: String, default: '' },
  size: { type: Number, default: 28 }
})

// 模型名 → 品牌 logo；同一模型名只查一次
const cache = new Map()
const logo = ref(null)
const failed = ref(false)

async function lookup(model) {
  if (!model) {
    logo.value = null
    return
  }
  if (!cache.has(model)) {
    cache.set(model, fetch(`/api/model-logo?model=${encodeURIComponent(model)}`)
      .then((response) => (response.ok ? response.json() : { brand: null, url: null }))
      .catch(() => ({ brand: null, url: null })))
  }
  const result = await cache.get(model)
  // 等待期间模型已经换了：丢弃这次结果
  if (model !== props.model) return
  logo.value = result.url ? result : null
  failed.value = false
}

watch(() => props.model, lookup, { immediate: true })

const fallback = () => (props.name || props.model || 'A').trim().slice(0, 1).toUpperCase()
</script>

<template>
  <span class="avatar" :style="{ width: `${size}px`, height: `${size}px` }">
    <img
      v-if="logo && !failed"
      :src="logo.url"
      :alt="logo.brand"
      :title="`${logo.brand} · ${model}`"
      draggable="false"
      @error="failed = true">
    <span v-else class="avatar-fallback" :title="model || undefined" aria-hidden="true">{{ fallback() }}</span>
  </span>
</template>
