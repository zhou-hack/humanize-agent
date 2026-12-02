<script setup>
import { computed } from 'vue'
import ToolIcon from './ToolIcon.vue'
import { toolLabel } from '../toolSummary'

const props = defineProps({
  item: { type: Object, required: true },
  removable: Boolean
})
const emit = defineEmits(['remove'])

const icon = computed(() => props.item.kind === 'conversation' ? 'get_conversation' : props.item.tool)
const label = computed(() => props.item.kind === 'conversation'
  ? `历史对话 ${props.item.title || '未命名对话'}`
  : toolLabel(props.item.tool))
</script>

<template>
  <span class="rcard" :title="label">
    <ToolIcon :name="icon" />
    <span class="rcard-t">{{ label }}</span>
    <button v-if="removable" type="button" class="rcard-x" title="移除" aria-label="移除" @click="emit('remove')">
      <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>
    </button>
  </span>
</template>
