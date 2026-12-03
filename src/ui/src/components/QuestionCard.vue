<script setup>
import { computed, reactive, ref } from 'vue'
import ToolIcon from './ToolIcon.vue'

const OTHER = '\u0000other'
const KINDS = { single: '单选', multiple: '多选', boolean: '是非', text: '输入' }

const props = defineProps({ msg: { type: Object, required: true } })
const emit = defineEmits(['answer', 'dismiss'])

const step = ref(0)
const form = reactive({})
const others = reactive({})
for (const q of props.msg.questions) {
  form[q.id] = q.type === 'multiple' ? [] : q.type === 'boolean' ? null : ''
  others[q.id] = ''
}

const title = computed(() => {
  if (props.msg.resolved === 'answered') return '已回答'
  if (props.msg.resolved === 'dismissed') return '已跳过'
  return props.msg.title || 'Agent 想向你确认'
})

function valueOf(q) {
  const raw = form[q.id]
  const other = others[q.id].trim()
  if (q.type === 'text') return raw.trim() || null
  if (q.type === 'boolean') return raw
  if (q.type === 'single') return raw === OTHER ? other || null : raw || null
  const picked = q.options.map(o => o.label).filter(label => raw.includes(label))
  if (raw.includes(OTHER) && other) picked.push(other)
  return picked.length ? picked : null
}

const total = computed(() => props.msg.questions.length)
const current = computed(() => props.msg.questions[step.value])
const isLast = computed(() => step.value >= total.value - 1)
// 逐题作答：只校验当前这一题，提交时前面的题已经逐一通过
const missing = computed(() => current.value.required !== false && valueOf(current.value) === null)

function next() {
  if (missing.value) return
  if (isLast.value) submit()
  else step.value++
}

function submit() {
  if (missing.value || props.msg.resolved || props.msg.submitting) return
  emit('answer', props.msg.questions.map(q => ({ id: q.id, value: valueOf(q) })))
}

function focusOther(q) {
  if (q.type === 'single') form[q.id] = OTHER
  else if (!form[q.id].includes(OTHER)) form[q.id].push(OTHER)
}

function display(value) {
  if (value === null || value === undefined) return '（未回答）'
  if (typeof value === 'boolean') return value ? '是' : '否'
  return Array.isArray(value) ? value.join('、') : value
}

const summary = computed(() => (props.msg.answers ?? []).map(a => ({
  question: props.msg.questions.find(q => q.id === a.id)?.question ?? a.id,
  value: display(a.value)
})))
</script>

<template>
  <div class="qcard" :class="{ done: msg.resolved, warn: !msg.resolved }">
    <div class="qhead">
      <ToolIcon name="ask_user" />{{ title }}
      <span class="tag">ask_user</span>
    </div>

    <template v-if="msg.resolved === 'answered'">
      <div v-for="item in summary" :key="item.question" class="sum">
        {{ item.question }}
        <div>{{ item.value }}</div>
      </div>
    </template>

    <template v-else-if="!msg.resolved">
      <div v-if="total > 1" class="qstep">第 {{ step + 1 }} / {{ total }} 题</div>
      <fieldset v-for="q in [current]" :key="q.id" class="q">
        <legend>
          {{ q.question }}
          <small>{{ KINDS[q.type] }}<template v-if="q.required === false"> · 可选</template></small>
        </legend>

        <template v-if="q.type === 'single' || q.type === 'multiple'">
          <label v-for="o in q.options" :key="o.label" class="ro-opt">
            <input
              v-model="form[q.id]"
              :type="q.type === 'single' ? 'radio' : 'checkbox'"
              :name="`${msg.callId}-${q.id}`"
              :value="o.label">
            <span>{{ o.label }}<small v-if="o.description">{{ o.description }}</small></span>
          </label>
          <label v-if="q.allow_other" class="ro-opt">
            <input
              v-model="form[q.id]"
              :type="q.type === 'single' ? 'radio' : 'checkbox'"
              :name="`${msg.callId}-${q.id}`"
              :value="OTHER">
            <span>其他</span>
            <input
              v-model="others[q.id]"
              class="tx inline"
              type="text"
              maxlength="500"
              placeholder="自定义答案"
              @focus="focusOther(q)">
          </label>
        </template>

        <div v-else-if="q.type === 'boolean'" class="yn">
          <button type="button" :class="{ on: form[q.id] === true }" @click="form[q.id] = true">是</button>
          <button type="button" :class="{ on: form[q.id] === false }" @click="form[q.id] = false">否</button>
        </div>

        <textarea
          v-else
          v-model="form[q.id]"
          class="tx"
          rows="2"
          maxlength="2000"
          :placeholder="q.placeholder || '请输入…'"></textarea>
      </fieldset>

      <div v-if="msg.error" class="q-err">{{ msg.error }}</div>
      <div class="qact">
        <button v-if="step > 0" class="btn" :disabled="msg.submitting" @click="step--">上一题</button>
        <button class="btn pri" :disabled="missing || msg.submitting" @click="next">{{ isLast ? '提交回答' : '下一题' }}</button>
        <button class="btn" :disabled="msg.submitting" @click="emit('dismiss')">跳过</button>
      </div>
    </template>
  </div>
</template>
