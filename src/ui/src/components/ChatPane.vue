<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import MessageItem from './MessageItem.vue'
import ToolIcon from './ToolIcon.vue'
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

// 任务在跑、但模型还没给出任何可见内容时（刚发送、工具结果刚回来、思考刚结束），显示「思考中」占位
const waiting = computed(() => {
  if (props.view !== 'chat' || !props.composer.running) return false
  const list = props.msgs
  const last = list.at(-1)
  if (!last) return false
  if (last.kind === 'user') return true
  if (last.kind === 'thinking') return !last.streaming
  if (last.kind === 'chip') {
    // 同一批并行调用里还有没完成的，就不算在等模型
    for (let i = list.length - 1; i >= 0 && list[i].kind === 'chip'; i--) {
      const step = list[i].step
      if (!step || step.status === 'running' || step.status === 'wait') return false
    }
    return true
  }
  return false
})

watch([() => props.msgs, waiting], () => {
  if (props.view !== 'chat') return
  nextTick(() => {
    const el = scroller.value
    if (el) el.scrollTop = el.scrollHeight
  })
}, { deep: true })

defineExpose({
  focus: () => composerRef.value?.focus(),
  fill: (text) => composerRef.value?.fill(text),
  attach: (item) => composerRef.value?.attach(item)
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
        <div v-if="waiting" class="think-live" role="status"><ToolIcon name="thinking" />思考中…</div>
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
