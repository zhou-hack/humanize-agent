<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'

const props = defineProps({
  open: Boolean,
  align: { type: String, default: 'left' },
  width: { type: String, default: '' }
})
const emit = defineEmits(['close'])
const root = ref(null)

function onPointerDown(event) {
  if (props.open && root.value && !root.value.contains(event.target)) emit('close')
}
function onKeyDown(event) {
  if (props.open && event.key === 'Escape') emit('close')
}

onMounted(() => {
  document.addEventListener('pointerdown', onPointerDown)
  document.addEventListener('keydown', onKeyDown)
})
onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onPointerDown)
  document.removeEventListener('keydown', onKeyDown)
})
</script>

<template>
  <div ref="root" class="anchor">
    <slot name="trigger" />
    <Transition name="pop">
      <div v-show="open" class="pop" :class="align" :style="width ? { width } : null">
        <slot />
      </div>
    </Transition>
  </div>
</template>
