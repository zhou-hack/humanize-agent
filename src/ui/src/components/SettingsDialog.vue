<script setup>
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { getLlmSettings, saveLlmSettings } from '../api'

const props = defineProps({ open: Boolean, running: Boolean, firstRun: Boolean })
const emit = defineEmits(['close', 'saved'])

const PROVIDERS = [
  { id: 'anthropic', label: 'Anthropic', hint: 'Messages 协议' },
  { id: 'openai', label: 'OpenAI', hint: 'Responses / Chat Completions' }
]
const MODES = [
  { id: 'responses', label: 'Responses' },
  { id: 'chat_completions', label: 'Chat Completions' }
]

const form = reactive({
  provider: 'anthropic', model: '', baseUrl: '', apiKey: '', apiMode: 'responses', maxTokens: 4096, contextTokens: 272000
})
const CONTEXT_PRESETS = [
  { label: '128K', value: 128000 },
  { label: '200K', value: 200000 },
  { label: '272K', value: 272000 },
  { label: '400K', value: 400000 },
  { label: '960K', value: 960000 },
  { label: '1M', value: 1000000 }
]
const unlimited = computed(() => form.maxTokens === null)
let lastLimit = 4096

function toggleUnlimited() {
  if (unlimited.value) {
    form.maxTokens = lastLimit
  } else {
    lastLimit = Number(form.maxTokens) || 4096
    form.maxTokens = null
  }
}
const info = ref(null)
const loading = ref(false)
const saving = ref(false)
const error = ref('')
const modelInput = ref(null)

const keyPlaceholder = computed(() => {
  if (info.value?.apiKeyHint && info.value.provider === form.provider) {
    return `已保存 ${info.value.apiKeyHint}，留空则保持不变`
  }
  return form.provider === 'openai' ? 'sk-…' : 'sk-ant-…'
})
const sourceText = computed(() => {
  if (!info.value?.configured) return '尚未配置，保存后立即生效。'
  return info.value.source === 'env'
    ? '当前使用 .env 中的配置；保存后将改用此处的设置（写入本机文件）。'
    : '当前使用此处保存的设置。'
})
const canSave = computed(() => !props.running && !saving.value && !loading.value && form.model.trim().length > 0)

watch(() => props.open, async (open) => {
  if (!open) return
  error.value = ''
  form.apiKey = ''
  loading.value = true
  try {
    info.value = await getLlmSettings()
    Object.assign(form, {
      provider: info.value.provider,
      model: info.value.model,
      baseUrl: info.value.baseUrl,
      apiMode: info.value.apiMode,
      maxTokens: info.value.maxTokens,
      contextTokens: info.value.contextTokens
    })
  } catch (err) {
    error.value = err.message
  } finally {
    loading.value = false
  }
  await nextTick()
  modelInput.value?.focus()
})

async function save() {
  if (!canSave.value) return
  saving.value = true
  error.value = ''
  try {
    const view = await saveLlmSettings({
      ...form,
      maxTokens: form.maxTokens === null ? null : Number(form.maxTokens),
      contextTokens: Number(form.contextTokens)
    })
    info.value = view
    emit('saved', view)
    emit('close')
  } catch (err) {
    error.value = err.message
  } finally {
    saving.value = false
  }
}
</script>

<template>
  <Teleport to="body">
    <Transition name="fade">
      <div v-if="open" class="modal" @pointerdown.self="emit('close')" @keydown.esc="emit('close')">
        <form class="dlg" role="dialog" aria-modal="true" aria-label="模型设置" @submit.prevent="save">
          <header class="dlg-head">
            <h2>模型设置</h2>
            <button type="button" class="ib" title="关闭" aria-label="关闭" @click="emit('close')">
              <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>
            </button>
          </header>
          <p class="dlg-note" :class="{ warn: firstRun && !info?.configured }">
            {{ firstRun && !info?.configured ? '还没有可用的模型，请先完成配置。' : sourceText }}
          </p>

          <div class="field">
            <span class="field-l">协议</span>
            <div class="seg2">
              <button
                v-for="p in PROVIDERS"
                :key="p.id"
                type="button"
                :class="{ on: form.provider === p.id }"
                @click="form.provider = p.id">
                {{ p.label }}<small>{{ p.hint }}</small>
              </button>
            </div>
          </div>

          <label class="field">
            <span class="field-l">模型名</span>
            <input ref="modelInput" v-model="form.model" class="tx" maxlength="200" placeholder="例如 claude-sonnet-4 / gpt-5" autocomplete="off">
          </label>

          <label class="field">
            <span class="field-l">Base URL <em>可选，留空使用官方地址</em></span>
            <input v-model="form.baseUrl" class="tx" placeholder="https://api.example.com/v1" autocomplete="off">
          </label>

          <label class="field">
            <span class="field-l">API Key</span>
            <input v-model="form.apiKey" class="tx" type="password" :placeholder="keyPlaceholder" autocomplete="new-password">
            <span class="field-h">只保存在本机文件中，页面不会回显完整 Key。</span>
          </label>

          <div v-if="form.provider === 'openai'" class="field">
            <span class="field-l">接口模式</span>
            <div class="seg2 compact">
              <button v-for="m in MODES" :key="m.id" type="button" :class="{ on: form.apiMode === m.id }" @click="form.apiMode = m.id">
                {{ m.label }}
              </button>
            </div>
          </div>

          <div class="field">
            <span class="field-l">最大输出 token</span>
            <div class="inline-row">
              <input
                v-model="form.maxTokens"
                class="tx"
                type="number"
                min="1"
                max="1000000"
                step="1"
                :disabled="unlimited"
                :placeholder="unlimited ? '不限制' : ''">
              <button type="button" class="pchip" :class="{ on: unlimited }" @click="toggleUnlimited">不限制</button>
            </div>
            <span v-if="unlimited && form.provider === 'anthropic'" class="field-h">Anthropic 接口必须带上限，不限制时按 64000 发送。</span>
          </div>

          <div class="field">
            <span class="field-l">上下文长度 <em>token</em></span>
            <input v-model="form.contextTokens" class="tx" type="number" min="8000" max="10000000" step="1000">
            <div class="presets">
              <button
                v-for="p in CONTEXT_PRESETS"
                :key="p.value"
                type="button"
                class="pchip"
                :class="{ on: Number(form.contextTokens) === p.value }"
                @click="form.contextTokens = p.value">
                {{ p.label }}
              </button>
            </div>
            <span class="field-h">用量达到 95% 时，自动把较早的对话压缩成摘要后继续。</span>
          </div>

          <div v-if="error" class="q-err">{{ error }}</div>
          <div v-if="running" class="field-h">任务运行期间不能修改，请等待完成或先中止。</div>

          <footer class="dlg-foot">
            <button type="button" class="btn" @click="emit('close')">取消</button>
            <button type="submit" class="btn pri" :disabled="!canSave">{{ saving ? '正在保存…' : '保存并生效' }}</button>
          </footer>
        </form>
      </div>
    </Transition>
  </Teleport>
</template>
