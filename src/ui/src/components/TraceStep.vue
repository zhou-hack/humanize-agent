<script setup>
import { computed, ref } from 'vue'
import ToolIcon from './ToolIcon.vue'

const props = defineProps({ step: { type: Object, required: true } })

const LABEL = { running: '执行中', ok: '成功', err: '失败', wait: '等待' }

const open = ref(false)
const label = computed(() => LABEL[props.step.status])
const args = computed(() => JSON.stringify(props.step.args, null, 2))
</script>

<template>
  <article class="tstep" :class="{ open, pulse: step.status === 'wait' }">
    <button class="tstep-head" @click="open = !open">
      <span class="st" :class="step.status">{{ label }}</span>
      <span class="name"><ToolIcon :name="step.name" />{{ step.name }}</span>
      <svg class="chev" width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="m9 6 6 6-6 6"/></svg>
    </button>
    <div class="tstep-body">
      <div>
        <div class="lbl">输入</div>
        <pre>{{ args }}</pre>
        <template v-if="step.output">
          <div class="lbl">输出</div>
          <pre>{{ step.output }}</pre>
        </template>
      </div>
    </div>
  </article>
</template>
