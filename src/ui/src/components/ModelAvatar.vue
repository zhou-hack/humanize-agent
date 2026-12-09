<script setup>
import { computed, ref, watch } from 'vue'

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

/**
 * 图标在头像里的大小与位置。
 * 图标素材的图形四周留有透明边，各图标的留白不同：一律放大会把顶到边的图形切掉，
 * 不放大则留白多的显得小。服务端按每个图标的实际图形算出缩放比例 scale（相对头像宽度），
 * 以及图形中心相对素材中心的偏移 offset（占素材宽度的比例），这里把图形摆到头像正中。
 */
const imageStyle = computed(() => {
  const fit = logo.value?.fit
  const scale = fit?.scale ?? 1.3
  const size = `${Math.round(scale * 1000) / 10}%`
  // 图片左上角钉在头像中心，先退回自身的一半到居中；图形中心在素材里偏了 offset，再往回移 offset × 缩放
  const dx = -50 - (fit?.offsetX ?? 0) * scale * 100
  const dy = -50 - (fit?.offsetY ?? 0) * scale * 100
  return {
    width: size,
    height: size,
    transform: `translate(${dx.toFixed(2)}%, ${dy.toFixed(2)}%)`
  }
})
</script>

<template>
  <span
    class="mlogo"
    :class="{ 'mlogo-dark': logo?.fit?.dark }"
    :style="{ width: `${size}px`, height: `${size}px` }">
    <img
      v-if="logo && !failed"
      :src="logo.url"
      :alt="logo.brand"
      :title="`${logo.brand} · ${model}`"
      :style="imageStyle"
      draggable="false"
      @error="failed = true">
    <span v-else class="mlogo-fallback" :title="model || undefined" aria-hidden="true">{{ fallback() }}</span>
  </span>
</template>
