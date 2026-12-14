<script setup>
import { computed } from 'vue'
import ToolIcon from './ToolIcon.vue'

const props = defineProps({ msg: { type: Object, required: true } })
const emit = defineEmits(['decide'])

const title = computed(() => {
  if (props.msg.resolved === 'ok') return '已允许'
  if (props.msg.resolved === 'no') return '已拒绝'
  return '需要你的批准'
})
</script>

<template>
  <div class="qcard" :class="{ done: msg.resolved, warn: !msg.resolved }">
    <div class="qhead">
      <ToolIcon name="approval" />{{ title }}
      <span class="tag">执行命令</span>
      <span v-if="msg.agentRole" class="tag">成员 · {{ msg.agentRole }}</span>
      <span v-if="msg.risk === 'destructive'" class="tag danger">高风险</span>
    </div>
    <pre class="cmd">{{ msg.command }}</pre>
    <div class="cwd">工作目录：{{ msg.cwd }}</div>
    <div v-if="!msg.resolved" class="qact">
      <button class="btn pri" @click="emit('decide', true)">允许</button>
      <button class="btn" @click="emit('decide', false)">拒绝</button>
    </div>
  </div>
</template>
