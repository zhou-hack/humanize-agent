<script setup>
import { computed, nextTick, ref, watch } from 'vue'
import MessageItem from './MessageItem.vue'
import GroupThread from './GroupThread.vue'
import ModelAvatar from './ModelAvatar.vue'
import ToolIcon from './ToolIcon.vue'
import Composer from './Composer.vue'
import { argSummary } from '../toolSummary'
import { parseRefs } from '../convRefs'

const props = defineProps({
  view: { type: String, default: 'home' },
  title: { type: String, default: '' },
  msgs: { type: Array, required: true },
  sideClosed: Boolean,
  traceOpen: Boolean,
  /** 历史会话里有团队运行时，也可以打开轨迹抽屉回看。 */
  traceAvailable: Boolean,
  historyLoading: Boolean,
  historyError: { type: String, default: '' },
  historyHasMore: Boolean,
  queued: { type: Array, default: () => [] },
  composer: { type: Object, required: true },
  /** 群聊界面（多 Agent 模式）：主管、成员和频道消息按时间排在一起。 */
  team: Boolean,
  channel: { type: Array, default: () => [] },
  agents: { type: Array, default: () => [] },
  leadModel: { type: String, default: '' }
})
const emit = defineEmits([
  'citation', 'send', 'stop', 'send-now', 'retry', 'edit', 'decide', 'answer', 'open-side', 'toggle-trace', 'fork', 'resume',
  'update:mode', 'update:effort', 'select-workspace', 'history-more', 'history-retry', 'open-relay'
])

const SUGGESTIONS = ['帮我复盘本周', '根据档案写简历', '模拟项目面试', '对比升学与就业']
const TEAM_SUGGESTIONS = ['拆成几块并行做', '让两个模型互相审查', '调研后出方案', '修复报错并补测试']

// 群聊头部的参与者：主管加上所有出现过的成员（模型头像叠在一起）
const participants = computed(() => [
  { id: 'lead', name: '主管', model: props.leadModel },
  ...props.agents.map((agent) => ({ id: agent.id, name: agent.role, model: agent.model }))
])
const busyCount = computed(() => props.agents.filter((agent) => ['running', 'waiting', 'paused'].includes(agent.status)).length)
const scroller = ref(null)

// 相邻的相同调用（同一工具、同一参数摘要，中间只隔着思考块）合并成一张卡片，显示 ×N；
// 夹在它们之间的思考块不再单独展示
const displayMsgs = computed(() => {
  const out = []
  // 读取对话只显示标题：标题取自对话列表和用户引用的历史对话卡片
  const titles = new Map((props.composer.conversations ?? []).map(c => [c.id, c.title]))
  for (const m of props.msgs) {
    if (m.kind !== 'user') continue
    for (const r of parseRefs(m.text).refs) if (r.kind === 'conversation' && r.title) titles.set(r.id, r.title)
  }
  for (const m of props.msgs) {
    if (m.kind === 'chip' && m.step) {
      let i = out.length - 1
      while (i >= 0 && out[i].kind === 'thinking') i--
      const prev = out[i]
      const isConv = m.tool === 'get_conversation'
      const convId = isConv ? m.step.args?.id : undefined
      // 同一个对话只对应一个 id，无论分页参数如何都合并
      const sig = isConv ? `${m.tool}|${convId}` : `${m.tool}|${argSummary(m.step.args)}`
      const label = isConv ? (titles.get(convId) || '历史对话') : undefined
      if (prev?.group && prev.sig === sig) {
        out.length = i + 1
        prev.group.push(m)
        continue
      }
      out.push({ ...m, sig, label, group: [m] })
    } else {
      out.push(m)
    }
  }
  return out
})
const composerRef = ref(null)

// 重试只给实时对话里、任务已结束时的最后一条回复
const retryId = computed(() => {
  if (props.view !== 'chat' || props.composer.running) return ''
  for (let i = props.msgs.length - 1; i >= 0; i--) {
    if (props.msgs[i].kind === 'agent') return props.msgs[i].id
    if (props.msgs[i].kind === 'user') return ''
  }
  return ''
})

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

watch([() => props.msgs, waiting, () => props.queued.length, () => props.channel.length, busyCount], () => {
  if (props.view !== 'chat') return
  nextTick(() => {
    const el = scroller.value
    if (el) el.scrollTop = el.scrollHeight
  })
}, { deep: true })

defineExpose({
  focus: () => composerRef.value?.focus(),
  append: (text) => composerRef.value?.append(text),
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
      <span v-if="team && view !== 'home'" class="gc-members" :title="participants.map((p) => p.name).join('、')">
        <span class="gc-stack">
          <ModelAvatar v-for="p in participants.slice(0, 5)" :key="p.id" :model="p.model" :name="p.name" :size="22" />
        </span>
        <span class="gc-count">{{ participants.length }} 位{{ busyCount ? ` · ${busyCount} 位在忙` : '' }}</span>
      </span>
      <span class="grow"></span>
      <button v-if="view === 'chat' || traceAvailable" class="ghost" :class="{ on: traceOpen }" @click="emit('toggle-trace')">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 12h10M4 18h6"/></svg>
        {{ view === 'chat' ? '执行轨迹' : '团队回看' }}
      </button>
    </header>

    <div v-if="view !== 'home'" ref="scroller" class="scroll">
      <div class="thread" :class="{ 'thread-group': team }">
        <div v-if="view === 'history' && historyError" class="side-err">
          <span>{{ historyError }}</span>
          <button class="link" @click="emit('history-retry')">重试</button>
        </div>
        <GroupThread
          v-if="team"
          :msgs="msgs"
          :channel="channel"
          :agents="agents"
          :lead-model="leadModel"
          :waiting="waiting"
          :queued="queued"
          :readonly="view === 'history'"
          @decide="(id, ok) => emit('decide', id, ok)"
          @answer="(id, answers) => emit('answer', id, answers)"
          @send-now="id => emit('send-now', id)"
          @reply="name => composerRef?.fill(`@${name} `)" />
        <TransitionGroup v-else name="msg">
          <MessageItem
            v-for="m in displayMsgs"
            :key="m.id"
            :msg="m"
            @citation="emit('citation', $event)"
            :can-retry="m.id === retryId"
            :can-edit="view === 'chat' && !composer.running"
            @edit="text => emit('edit', m.id, text)"
            @retry="emit('retry', m.id)"
            @decide="(id, ok) => emit('decide', id, ok)"
            @answer="(id, answers) => emit('answer', id, answers)" />
        </TransitionGroup>
        <div v-if="waiting && !team" class="think-live" role="status"><ToolIcon name="thinking" />思考中…</div>
        <div v-for="q in team ? [] : queued" :key="q.id" class="m m-user m-queued">
          <div class="msg-u q" tabindex="0">
            <span class="q-text">{{ q.text }}</span>
            <span class="q-act">
              <span class="q-tag">排队中</span>
              <button class="q-btn" @click="emit('send-now', q.id)">立即发送</button>
            </span>
          </div>
        </div>
        <div v-if="view === 'history' && historyLoading && !msgs.length" class="none">正在读取消息…</div>
        <button v-if="view === 'history' && historyHasMore" class="more-btn" :disabled="historyLoading" @click="emit('history-more')">
          {{ historyLoading ? '正在加载…' : '加载后续消息' }}
        </button>
      </div>
    </div>

    <div v-if="view !== 'history'" class="dock">
      <h1 class="hero">{{ team ? '想让团队做什么？' : '这周有什么新进展？' }}</h1>
      <!-- 手机发来的任务正在执行：会话被占用，说明这段时间不能在这里发消息 -->
      <div v-if="composer.phoneBusy" class="phone-busy" role="status">
        <i class="relay-dot wait"></i>
        <span>正在处理手机发来的任务，结束后可以继续在这里对话。</span>
        <button class="link" @click="emit('open-relay')">查看进度</button>
      </div>
      <Composer
        ref="composerRef"
        v-bind="composer"
        :group="team"
        @send="text => emit('send', text)"
        @stop="emit('stop')"
        @update:mode="value => emit('update:mode', value)"
        @update:effort="value => emit('update:effort', value)"
        @select-workspace="path => emit('select-workspace', path)" />
      <div class="chips">
        <button v-for="s in team ? TEAM_SUGGESTIONS : SUGGESTIONS" :key="s" @click="composerRef?.append(s)">{{ s }}</button>
      </div>
    </div>

    <div v-else class="ro">
      历史对话
      <button class="btn" @click="emit('resume')">继续这条对话</button>
      <button class="btn" @click="emit('fork')">基于此对话开启新对话</button>
    </div>
  </section>
</template>
