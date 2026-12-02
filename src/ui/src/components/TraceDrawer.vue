<script setup>
import TraceStep from './TraceStep.vue'

defineProps({
  steps: { type: Array, required: true },
  status: { type: String, required: true },
  tokens: { type: Number, required: true }
})
const emit = defineEmits(['close'])
</script>

<template>
  <div class="trace-in">
    <div class="th">
      执行轨迹<span class="grow"></span>
      <button class="ib" title="关闭" aria-label="关闭" @click="emit('close')">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>
      </button>
    </div>
    <div class="stat">
      <span>状态 <b>{{ status }}</b></span>
      <span>步骤 <b>{{ steps.length }}</b></span>
      <span><b>{{ tokens }}</b> tokens</span>
    </div>
    <div class="trace-body">
      <div v-if="!steps.length" class="none">还没有执行任何步骤</div>
      <TransitionGroup name="step">
        <TraceStep v-for="s in steps" :key="s.id" :step="s" />
      </TransitionGroup>
    </div>
  </div>
</template>
