<script setup>
import { computed, ref } from 'vue'
import LifeMark from './LifeMark.vue'

const props = defineProps({ offer: Object, active: Boolean, disabled: Boolean })
defineEmits(['open'])
const expanded = ref(false)
const subtitle = computed(() => {
  if (props.offer.mode === 'branch') return '比较短期反馈和长期取舍'
  if (props.offer.mode === 'roundtable') return '听听两个时间点的自己怎么选'
  return '告诉那时的自己，后来发生了什么'
})
</script>

<template>
  <div v-if="active || offer.opened" class="life-entry" :class="{ active }">
    <div class="life-entry-row">
      <template v-if="active">
        <span class="life-rule"></span>
        <span>{{ offer.mode === 'branch' ? '从同一个起点出发' : offer.date || offer.title }}</span>
        <span class="life-rule"></span>
      </template>
      <button v-else class="life-invite replay" :disabled="disabled" @click="$emit('open')">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
          <path d="M3 11a9 9 0 1 1 2.5 7M3 5v6h6M12 7v5l3 2"/>
        </svg>{{ offer.label }}
      </button>
      <button v-if="offer.quote" class="life-source" :aria-expanded="expanded" @click="expanded = !expanded">
        {{ expanded ? '收起原话' : '当时的原话' }}
        <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" aria-hidden="true"><path d="m3 6 5 5 5-5"/></svg>
      </button>
    </div>
    <blockquote v-if="expanded && offer.quote">
      <small v-if="!active">{{ offer.date }}</small>{{ offer.quote }}
    </blockquote>
  </div>
  <button v-else class="life-invite preview" :disabled="disabled" @click="$emit('open')">
    <LifeMark :mode="offer.mode" />
    <span>{{ offer.label }}<small>{{ subtitle }}</small></span>
    <svg class="life-arrow" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
      <path d="M4 12h16m-7-7 7 7-7 7"/>
    </svg>
  </button>
</template>
