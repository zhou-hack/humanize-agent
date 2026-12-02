<script setup>
import { nextTick, ref, watch } from 'vue'
import MessageItem from './MessageItem.vue'
import Composer from './Composer.vue'

const props = defineProps({
  view: { type: String, default: 'home' },
  title: { type: String, default: '' },
  msgs: { type: Array, required: true },
  sideClosed: Boolean,
  traceOpen: Boolean,
  historyLoading: Boolean,
  historyError: { type: String, default: '' },
  historyHasMore: Boolean,
  composer: { type: Object, required: true }
})
const emit = defineEmits([
  'send', 'stop', 'decide', 'answer', 'open-side', 'toggle-trace', 'fork',
  'update:mode', 'update:effort', 'select-workspace', 'history-more', 'history-retry'
])

const SUGGESTIONS = ['拆解并实现功能', '修复报错', '审阅改动', '解释代码']
const scroller = ref(null)
const composerRef = ref(null)

watch(() => props.msgs, () => {
  if (props.view !== 'chat') return
  nextTick(() => {
    const el = scroller.value
    if (el) el.scrollTop = el.scrollHeight
  })
}, { deep: true })

defineExpose({
  focus: () => composerRef.value?.focus(),
  fill: (text) => composerRef.value?.fill(text)
})
</script>

<template>
  <section class="stage" :data-view="view">
    <header class="head">
      <button v-if="sideClosed" class="ib" title="展开侧栏" aria-label="展开侧栏" @click="emit('open-side')">
        <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/></svg>
      </button>
      <span class="ttl">{{ title }}</span>
      <span class="grow"></span>
      <button v-if="view === 'chat'" class="ghost" :class="{ on: traceOpen }" @click="emit('toggle-trace')">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 12h10M4 18h6"/></svg>
        执行轨迹
      </button>
    </header>

    <div v-if="view !== 'home'" ref="scroller" class="scroll">
      <div class="thread">
        <div v-if="view === 'history' && historyError" class="side-err">
          <span>{{ historyError }}</span>
          <button class="link" @click="emit('history-retry')">重试</button>
        </div>
        <TransitionGroup name="msg">
          <MessageItem
            v-for="m in msgs"
            :key="m.id"
            :msg="m"
            @decide="(id, ok) => emit('decide', id, ok)"
            @answer="(id, answers) => emit('answer', id, answers)" />
        </TransitionGroup>
        <div v-if="view === 'history' && historyLoading && !msgs.length" class="none">正在读取消息…</div>
        <button v-if="view === 'history' && historyHasMore" class="more-btn" :disabled="historyLoading" @click="emit('history-more')">
          {{ historyLoading ? '正在加载…' : '加载后续消息' }}
        </button>
      </div>
    </div>

    <div v-if="view !== 'history'" class="dock">
      <h1 class="hero">想让 Agent 做什么？</h1>
      <Composer
        ref="composerRef"
        v-bind="composer"
        @send="text => emit('send', text)"
        @stop="emit('stop')"
        @update:mode="value => emit('update:mode', value)"
        @update:effort="value => emit('update:effort', value)"
        @select-workspace="path => emit('select-workspace', path)" />
      <div class="chips">
        <button v-for="s in SUGGESTIONS" :key="s" @click="composerRef?.fill(s)">{{ s }}</button>
      </div>
    </div>

    <div v-else class="ro">
      只读历史对话，不能继续或修改
      <button class="btn" @click="emit('fork')">基于此对话开启新对话</button>
    </div>
  </section>
</template>
