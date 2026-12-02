<script setup>
import { computed } from 'vue'
import ToolIcon from './ToolIcon.vue'
import { toolLabel } from '../toolSummary'

const props = defineProps({
  item: { type: Object, required: true },
  removable: Boolean
})
const emit = defineEmits(['remove'])

const ICONS = { conversation: 'get_conversation', skill: 'read_skill', mcp: 'mcp' }
const icon = computed(() => ICONS[props.item.kind] ?? props.item.tool)
const label = computed(() => {
  const { kind } = props.item
  if (kind === 'conversation') return `历史对话 ${props.item.title || '未命名对话'}`
  if (kind === 'skill') return `技能 ${props.item.name}`
  if (kind === 'mcp') return `MCP ${props.item.id}`
  return toolLabel(props.item.tool)
})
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
