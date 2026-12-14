<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'

const props = defineProps({
  open: Boolean,
  anchor: { type: Object, default: null },
  items: { type: Array, default: () => [] }
})
const emit = defineEmits(['close', 'select'])

const el = ref(null)
const style = ref({})
const armed = ref('')

watch(() => props.open, async (open) => {
  armed.value = ''
  if (!open || !props.anchor) return
  await nextTick()
  const rect = props.anchor.getBoundingClientRect()
  const width = el.value?.offsetWidth ?? 170
  const height = el.value?.offsetHeight ?? 80
  const left = Math.max(8, Math.min(rect.right - width + 4, innerWidth - width - 8))
  const below = rect.bottom + height + 12 <= innerHeight
  style.value = { left: `${left}px`, top: `${below ? rect.bottom + 4 : rect.top - height - 4}px` }
})

function choose(item) {
  if (item.confirm && armed.value !== item.key) {
    armed.value = item.key
    return
  }
  emit('select', item.key)
  emit('close')
}

function onPointerDown(event) {
  if (props.open && el.value && !el.value.contains(event.target)) emit('close')
}
function onKeyDown(event) {
  if (props.open && event.key === 'Escape') {
    event.preventDefault()
    emit('close')
  }
}
onMounted(() => {
  document.addEventListener('pointerdown', onPointerDown, true)
  document.addEventListener('keydown', onKeyDown)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onPointerDown, true)
  document.removeEventListener('keydown', onKeyDown)
})
</script>

<template>
  <Teleport to="body">
    <Transition name="pop">
      <div v-if="open" ref="el" class="ctx" :style="style" role="menu">
        <template v-for="item in items" :key="item.key ?? item.header">
          <div v-if="item.header" class="ctx-h">{{ item.header }}</div>
          <button
            v-else
            class="ctx-i"
            :class="{ danger: item.danger, armed: armed === item.key }"
            role="menuitem"
            @click="choose(item)">
            <span>{{ armed === item.key ? item.confirm : item.label }}</span>
            <svg v-if="item.checked" class="ck" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m5 12 5 5 9-10"/></svg>
          </button>
        </template>
      </div>
    </Transition>
  </Teleport>
</template>
