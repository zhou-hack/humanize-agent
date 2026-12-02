<script setup>
import { computed, reactive } from 'vue'

const OTHER = '\u0000other'

const props = defineProps({ msg: { type: Object, required: true } })
const emit = defineEmits(['answer', 'dismiss'])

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
const tone = computed(() => props.msg.resolved === 'answered' ? 'ok' : props.msg.resolved ? 'err' : 'wait')

function isOptional(q) {
  return q.required === false
}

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

const missing = computed(() =>
  props.msg.questions.some(q => !isOptional(q) && valueOf(q) === null)
)

function submit() {
  if (missing.value || props.msg.resolved) return
  emit('answer', props.msg.questions.map(q => ({ id: q.id, value: valueOf(q) })))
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
  <b :class="tone">{{ title }}</b>
  <span class="tag">ask_user</span>

  <template v-if="msg.resolved === 'answered'">
    <div v-for="item in summary" :key="item.question" class="q-sum">
      <div class="lbl" style="padding:6px 0 0">{{ item.question }}</div>
      <div>{{ item.value }}</div>
    </div>
  </template>

  <template v-else-if="!msg.resolved">
    <fieldset v-for="q in msg.questions" :key="q.id" class="q-item">
      <legend>
        {{ q.question }}
        <span class="q-kind">{{ { single: '单选', multiple: '多选', boolean: '是非', text: '输入' }[q.type] }}<template v-if="isOptional(q)">·可选</template></span>
      </legend>

      <template v-if="q.type === 'single' || q.type === 'multiple'">
        <label v-for="o in q.options" :key="o.label" class="q-opt">
          <input
            :type="q.type === 'single' ? 'radio' : 'checkbox'"
            :name="`${msg.callId}-${q.id}`"
            :value="o.label"
            v-model="form[q.id]" />
          <span>{{ o.label }}<small v-if="o.description">{{ o.description }}</small></span>
        </label>
        <label v-if="q.allow_other" class="q-opt">
          <input
            :type="q.type === 'single' ? 'radio' : 'checkbox'"
            :name="`${msg.callId}-${q.id}`"
            :value="OTHER"
            v-model="form[q.id]" />
          <span>其他</span>
          <input
            v-model="others[q.id]"
            class="q-text"
            type="text"
            maxlength="500"
            placeholder="自定义答案"
            @focus="q.type === 'single' ? form[q.id] = OTHER : (form[q.id].includes(OTHER) || form[q.id].push(OTHER))" />
        </label>
      </template>

      <div v-else-if="q.type === 'boolean'" class="row">
        <button type="button" :class="{ primary: form[q.id] === true }" @click="form[q.id] = true">是</button>
        <button type="button" :class="{ primary: form[q.id] === false }" @click="form[q.id] = false">否</button>
      </div>

      <textarea
        v-else
        v-model="form[q.id]"
        class="q-text"
        rows="2"
        maxlength="2000"
        :placeholder="q.placeholder || '请输入…'"></textarea>
    </fieldset>

    <div v-if="msg.error" class="lbl err" style="padding:4px 0">{{ msg.error }}</div>
    <div class="row">
      <button class="primary" :disabled="missing || msg.submitting" @click="submit">提交回答</button>
      <button @click="emit('dismiss')">跳过</button>
    </div>
  </template>
</template>
