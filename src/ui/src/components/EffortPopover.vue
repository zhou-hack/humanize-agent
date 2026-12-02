<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { EFFORT_LEVELS as LEVELS } from '../effort'

const props = defineProps({
  effort: { type: String, default: 'high' },
  modelName: { type: String, default: '' },
  open: Boolean
})
const emit = defineEmits(['update:effort'])

const LAST = LEVELS.length - 1
const THUMB = 15
const reduceMotion = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

const track = ref(null)
const stars = ref(null)
const index = computed(() => Math.max(0, LEVELS.findIndex(level => level.id === props.effort)))
const level = computed(() => LEVELS[index.value])
const isUltra = computed(() => index.value === LAST)
const view = ref(index.value / LAST)
const dragging = ref(false)
const intro = ref(false)
const bump = ref(0)
let down = null
let spawnTimer = null
let introTimer = null

watch(index, (value, previous) => {
  if (!dragging.value) view.value = value / LAST
  bump.value += 1
  if (value === LAST && previous !== LAST) burst()
})

watch(() => props.open, async (open) => {
  if (!open) return
  view.value = 0
  intro.value = true
  await nextTick()
  requestAnimationFrame(() => requestAnimationFrame(() => {
    view.value = index.value / LAST
    if (isUltra.value) setTimeout(burst, 260)
  }))
  clearTimeout(introTimer)
  introTimer = setTimeout(() => { intro.value = false }, 700)
})

function pointerPosition(event) {
  const rect = track.value.getBoundingClientRect()
  return Math.max(0, Math.min(1, (event.clientX - rect.left - THUMB) / (rect.width - THUMB * 2)))
}

function choose(position) {
  const next = Math.round(position * LAST)
  if (next !== index.value) emit('update:effort', LEVELS[next].id)
}

function onPointerDown(event) {
  track.value.setPointerCapture(event.pointerId)
  down = { x: event.clientX, id: event.pointerId }
  choose(pointerPosition(event))
  view.value = Math.round(pointerPosition(event) * LAST) / LAST
}

function onPointerMove(event) {
  if (!down) return
  if (!dragging.value) {
    if (Math.abs(event.clientX - down.x) < 3) return
    dragging.value = true
  }
  const position = pointerPosition(event)
  view.value = position
  choose(position)
}

function onPointerUp(event) {
  if (!down) return
  down = null
  dragging.value = false
  view.value = index.value / LAST
  track.value?.releasePointerCapture(event.pointerId)
}

function onKeyDown(event) {
  const step = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1 }[event.key]
  if (event.key === 'Home' || event.key === 'End') {
    event.preventDefault()
    emit('update:effort', LEVELS[event.key === 'Home' ? 0 : LAST].id)
  } else if (step) {
    event.preventDefault()
    emit('update:effort', LEVELS[Math.max(0, Math.min(LAST, index.value + step))].id)
  }
}

function reset() {
  emit('update:effort', LEVELS.find(item => item.def).id)
}

function spawn(fast = false) {
  const box = stars.value
  if (!box) return
  const streak = Math.random() < 0.3
  const height = 1.5 + Math.random() * 2.5
  const particle = document.createElement('i')
  particle.style.setProperty('--y', `${10 + Math.random() * 80}%`)
  particle.style.setProperty('--w', `${streak ? 8 + Math.random() * 14 : height}px`)
  particle.style.setProperty('--h', `${height}px`)
  particle.style.setProperty('--t', `${(fast ? 0.7 : 1.1) + Math.random() * 1.6}s`)
  particle.style.setProperty('--dx', `${(fast ? 110 : 70) + Math.random() * 190}px`)
  particle.addEventListener('animationend', () => particle.remove(), { once: true })
  box.append(particle)
}

function burst() {
  if (reduceMotion) return
  for (let i = 0; i < 24; i += 1) setTimeout(() => spawn(true), i * 14)
}

onMounted(() => {
  spawnTimer = setInterval(() => {
    const box = stars.value
    if (reduceMotion || !props.open || !isUltra.value || !box || box.childElementCount > 56) return
    const count = (dragging.value ? 2 : 1) + (Math.random() < 0.5 ? 1 : 0)
    for (let i = 0; i < count; i += 1) spawn()
  }, 70)
})
onBeforeUnmount(() => {
  clearInterval(spawnTimer)
  clearTimeout(introTimer)
})
</script>

<template>
  <div class="eff" :data-lv="isUltra ? 'ultra' : 'normal'">
    <div class="eff-head rise" style="--i:0">
      <Transition name="roll" mode="out-in">
        <div :key="level.id" class="eff-name">{{ level.label }}</div>
      </Transition>
      <button class="eff-reset" title="恢复默认（高）" aria-label="恢复默认" @click="reset">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/></svg>
      </button>
    </div>
    <div class="eff-subwrap rise" style="--i:1">
      <Transition name="roll" mode="out-in">
        <div :key="level.id" class="eff-sub">{{ modelName ? modelName + ' · ' : '' }}{{ level.desc.replace(/。$/, '') }}</div>
      </Transition>
    </div>
    <div
      ref="track"
      class="eff-track rise"
      :class="{ drag: dragging, intro, ultra: isUltra }"
      :style="{ '--f': view, '--i': 2 }"
      tabindex="0"
      role="slider"
      aria-label="推理强度"
      :aria-valuemin="0"
      :aria-valuemax="LAST"
      :aria-valuenow="index"
      :aria-valuetext="level.label"
      @pointerdown="onPointerDown"
      @pointermove="onPointerMove"
      @pointerup="onPointerUp"
      @pointercancel="onPointerUp"
      @keydown="onKeyDown">
      <div class="eff-fill"></div>
      <div class="eff-fill ultra"><div ref="stars" class="eff-stars"></div></div>
      <i
        v-for="(item, i) in LEVELS"
        :key="item.id"
        class="eff-dot"
        :class="{ past: i < index }"
        :style="{ left: `calc(${THUMB}px + (100% - ${THUMB * 2}px) * ${i / LAST})` }"></i>
      <div class="eff-thumb">
        <i v-if="bump" :key="bump" class="eff-ring"></i>
      </div>
    </div>
  </div>
</template>
