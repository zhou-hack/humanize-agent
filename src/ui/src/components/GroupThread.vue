<script setup>
import { computed, reactive, ref } from 'vue'
import MessageItem from './MessageItem.vue'
import ModelAvatar from './ModelAvatar.vue'
import RefCard from './RefCard.vue'
import { buildTimeline, mentionHtml, workingMembers } from '../groupChat'
import { parseRefs } from '../convRefs'
import { renderMarkdown } from '../markdown'
import { toolLabel } from '../toolSummary'

const props = defineProps({
  msgs: { type: Array, required: true },
  channel: { type: Array, default: () => [] },
  agents: { type: Array, default: () => [] },
  leadModel: { type: String, default: '' },
  /** 主管正在等模型出内容（刚发送、工具结果刚回来）。 */
  waiting: Boolean,
  queued: { type: Array, default: () => [] },
  /** 只读回看：没有「回复」操作。 */
  readonly: Boolean
})
const emit = defineEmits(['decide', 'answer', 'send-now', 'reply'])

const timeline = computed(() => buildTimeline({
  msgs: props.msgs,
  channel: props.channel,
  agents: props.agents,
  leadModel: props.leadModel
}))
const working = computed(() => workingMembers(props.agents))

// 长文本（派活说明、交付报告）默认折叠
const expanded = reactive(new Set())
const copiedKey = ref('')

function toggleLong(key) {
  if (expanded.has(key)) expanded.delete(key)
  else expanded.add(key)
}

function copy(item) {
  navigator.clipboard.writeText(item.text).then(() => {
    copiedKey.value = item.key
    setTimeout(() => { if (copiedKey.value === item.key) copiedKey.value = '' }, 1500)
  })
}

const userParts = (item) => parseRefs(item.text)
const chipLabel = (item) => {
  // 恢复出来的历史工具调用没有工具名，只显示次数
  const names = [...new Set(item.chips.map((chip) => toolLabel(chip.tool)).filter(Boolean))]
  const busy = item.chips.some((chip) => ['running', 'wait'].includes(chip.step?.status))
  const list = names.length ? ` · ${names.slice(0, 4).join('、')}${names.length > 4 ? '…' : ''}` : ''
  return `主管${busy ? '正在' : '用了'} ${item.chips.length} 次工具${list}`
}
</script>

<template>
  <div class="gc">
    <div v-for="item in timeline" :key="item.key" class="gc-item">
      <div v-if="item.type === 'day'" class="gc-day"><span>{{ item.text }}</span></div>

      <div v-else-if="item.type === 'event'" class="gc-event" :class="`gc-${item.tone}`" role="status">
        <span>{{ item.text }}</span>
        <pre v-if="item.detail" class="sys-detail">{{ item.detail }}</pre>
      </div>

      <details v-else-if="item.type === 'activity'" class="gc-act">
        <summary>{{ chipLabel(item) }}</summary>
        <div class="gc-act-body">
          <MessageItem v-for="chip in item.chips" :key="chip.id" :msg="chip" />
        </div>
      </details>

      <article v-else-if="item.type === 'card'" class="gc-row left">
        <ModelAvatar :model="item.who.model" :name="item.who.name" :size="34" />
        <div class="gc-col">
          <header class="gc-who"><span class="nm">{{ item.who.name }}</span><span class="ai-tag">AI</span></header>
          <MessageItem
            :msg="item.msg"
            @decide="(id, ok) => emit('decide', id, ok)"
            @answer="(id, answers) => emit('answer', id, answers)" />
        </div>
      </article>

      <article v-else class="gc-row" :class="item.side">
        <ModelAvatar v-if="item.side === 'left'" :model="item.who.model" :name="item.who.name" :size="34" />
        <div class="gc-col">
          <header class="gc-who">
            <span class="nm">{{ item.who.name }}</span>
            <span v-if="item.who.ai" class="ai-tag">AI</span>
            <span class="tm">{{ item.timeText }}</span>
            <span v-for="tag in item.tags" :key="tag.text" class="gc-tag" :class="tag.tone">{{ tag.text }}</span>
          </header>
          <div class="gc-bubble" :class="{ clamp: item.long && !expanded.has(item.key) }">
            <template v-if="item.format === 'user'">
              <div v-if="userParts(item).refs.length" class="rcards">
                <RefCard v-for="(r, i) in userParts(item).refs" :key="i" :item="r" />
              </div>
              <span class="gc-plain">{{ userParts(item).refs.length ? userParts(item).body : item.text }}</span>
            </template>
            <div v-else-if="item.format === 'markdown'" class="markdown" v-html="renderMarkdown(item.text)"></div>
            <span v-else class="gc-plain" v-html="mentionHtml(item.text, item.mentions)"></span>
          </div>
          <button v-if="item.long" class="gc-more" @click="toggleLong(item.key)">
            {{ expanded.has(item.key) ? '收起' : '展开全文' }}
          </button>
          <div v-if="!item.streaming" class="gc-tools">
            <button v-if="!readonly && item.who.id !== 'user'" class="tool-btn" title="回复" aria-label="回复" @click="emit('reply', item.who.name)">
              <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 14 4 9l5-5"/><path d="M20 20v-7a4 4 0 0 0-4-4H4"/></svg>
            </button>
            <button class="tool-btn" title="复制" aria-label="复制" @click="copy(item)">
              <svg v-if="copiedKey !== item.key" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
              <svg v-else viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="var(--ok)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>
            </button>
          </div>
        </div>
      </article>
    </div>

    <div v-if="waiting || working.length" class="gc-typing" role="status">
      <span class="gc-faces">
        <ModelAvatar v-if="waiting" :model="leadModel" name="主管" :size="22" />
        <ModelAvatar v-for="agent in working" :key="agent.id" :model="agent.model" :name="agent.role" :size="22" />
      </span>
      <span class="gc-typing-text">
        {{ [...(waiting ? ['主管'] : []), ...working.map((agent) => agent.role)].join('、') }}
        {{ working.some((agent) => agent.status === 'paused') && !waiting && working.length === 1 ? '已暂停' : '正在输入' }}
        <i class="gc-dots"><b></b><b></b><b></b></i>
      </span>
    </div>

    <div v-for="q in queued" :key="q.id" class="gc-row right">
      <div class="gc-col">
        <div class="gc-bubble gc-queued">
          <span class="gc-plain">{{ q.text }}</span>
          <span class="q-act">
            <span class="q-tag">排队中</span>
            <button class="q-btn" @click="emit('send-now', q.id)">立即发送</button>
          </span>
        </div>
      </div>
    </div>
  </div>
</template>
