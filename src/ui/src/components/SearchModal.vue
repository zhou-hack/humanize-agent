<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import { baseName, formatDay } from '../composables/useHistory'

const props = defineProps({
  open: Boolean,
  conversations: { type: Array, required: true },
  hasMore: Boolean,
  loading: Boolean
})
const emit = defineEmits(['close', 'open', 'more'])

const query = ref('')
const input = ref(null)

watch(() => props.open, async (open) => {
  if (!open) return
  query.value = ''
  await nextTick()
  input.value?.focus()
})

const results = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  return props.conversations.filter(item =>
    !keyword || `${item.title ?? ''} ${item.desc ?? ''} ${item.workspace ?? ''}`.toLowerCase().includes(keyword)
  )
})
</script>

<template>
  <Teleport to="body">
    <Transition name="fade">
      <div v-if="open" class="modal" @pointerdown.self="emit('close')" @keydown.esc="emit('close')">
        <div class="sbox" role="dialog" aria-modal="true" aria-label="搜索历史对话">
          <input ref="input" v-model="query" placeholder="搜索历史对话…" autocomplete="off">
          <div class="sres">
            <button v-for="item in results" :key="item.id" class="item" @click="emit('open', item)">
              <span class="t">{{ item.title || '未命名对话' }}</span>
              <small>{{ baseName(item.workspace) }} · {{ formatDay(item.last_message_at) }}</small>
            </button>
            <div v-if="!results.length" class="none">没有匹配的对话</div>
            <button v-if="hasMore" class="more-btn" :disabled="loading" @click="emit('more')">
              {{ loading ? '正在加载…' : '只搜索了已加载的归档，点此加载更多' }}
            </button>
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>
