<script setup>
import { computed, nextTick, reactive, ref, watch } from 'vue'
import { getLlmSettings, getSearchSettings, probeLlmSettings, saveLlmSettings, saveSearchSettings } from '../api'

const props = defineProps({ open: Boolean, running: Boolean, firstRun: Boolean })
const emit = defineEmits(['close', 'saved'])

const PROVIDERS = [
  { id: 'anthropic', label: 'Anthropic' },
  { id: 'openai', label: 'OpenAI' }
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
// 网页搜索：Tavily Key 留空则保持不变；没有 Key 时自动使用 Bing
const searchInfo = ref(null)
const tavilyKey = ref('')
const searchProxy = ref('')
const clearTavily = ref(false)
const tavilyPlaceholder = computed(() => {
  if (clearTavily.value) return '保存后清除已保存的 Key'
  if (searchInfo.value?.tavilyKeyHint) {
    const from = searchInfo.value.source === 'env' ? '（来自环境变量）' : ''
    return `已保存 ${searchInfo.value.tavilyKeyHint}${from}，留空则保持不变`
  }
  return 'tvly-…（留空则使用 Bing 搜索）'
})
const loading = ref(false)
const saving = ref(false)
const probing = ref(false)
const probeResult = ref(null)
const error = ref('')
const modelInput = ref(null)

const keyPlaceholder = computed(() => {
  if (info.value?.apiKeyHint && info.value.provider === form.provider) {
    return `已保存 ${info.value.apiKeyHint}，留空则保持不变`
  }
  return form.provider === 'openai' ? 'sk-…' : 'sk-ant-…'
})
const canSave = computed(() => !props.running && !saving.value && !loading.value && form.model.trim().length > 0)
const canProbe = computed(() => !props.running && !probing.value && !saving.value && !loading.value && form.model.trim().length > 0)

// 改动表单后，上一次的探测结果就不再适用
watch(form, () => { probeResult.value = null })

watch(() => props.open, async (open) => {
  if (!open) return
  error.value = ''
  form.apiKey = ''
  tavilyKey.value = ''
  clearTavily.value = false
  loading.value = true
  try {
    searchInfo.value = await getSearchSettings().catch(() => null)
    searchProxy.value = searchInfo.value?.proxy ?? ''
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
    const view = await saveLlmSettings(payload())
    info.value = view
    const typed = tavilyKey.value.trim()
    const update = {}
    if (typed || clearTavily.value) update.tavilyApiKey = clearTavily.value ? '' : typed
    if (searchProxy.value.trim() !== (searchInfo.value?.proxy ?? '')) update.proxy = searchProxy.value.trim()
    if (Object.keys(update).length) searchInfo.value = await saveSearchSettings(update)
    emit('saved', view)
    emit('close')
  } catch (err) {
    error.value = err.message
  } finally {
    saving.value = false
  }
}

function payload() {
  return {
    ...form,
    maxTokens: form.maxTokens === null ? null : Number(form.maxTokens),
    contextTokens: Number(form.contextTokens)
  }
}

// 用当前表单（未保存）发一条极小请求；API Key 留空则用已保存的。
async function probe() {
  if (!canProbe.value) return
  probing.value = true
  error.value = ''
  probeResult.value = null
  try {
    probeResult.value = await probeLlmSettings(payload())
  } catch (err) {
    error.value = err.message
  } finally {
    probing.value = false
  }
}

const seconds = (ms) => `${(ms / 1000).toFixed(1)}s`
const probeLine = computed(() => {
  const r = probeResult.value
  if (!r?.ok) return ''
  const parts = [`总耗时 ${seconds(r.latencyMs)}`]
  if (r.firstTokenMs !== null) parts.unshift(`首字 ${seconds(r.firstTokenMs)}`)
  parts.push(r.thinking.seen ? `返回思考（${r.thinking.chars} 字）` : '未返回思考')
  if (r.nonStream) parts.push(`非流式 ${seconds(r.nonStream.latencyMs)}`)
  if (r.usage) parts.push(`${r.usage.inputTokens} 入 / ${r.usage.outputTokens} 出 token`)
  return parts.join(' · ')
})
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
          <p v-if="firstRun && !info?.configured" class="dlg-note warn">请先配置模型。</p>

          <div class="field">
            <span class="field-l">协议</span>
            <div class="seg2">
              <button
                v-for="p in PROVIDERS"
                :key="p.id"
                type="button"
                :class="{ on: form.provider === p.id }"
                @click="form.provider = p.id">
                {{ p.label }}
              </button>
            </div>
          </div>

          <label class="field">
            <span class="field-l">模型名</span>
            <input ref="modelInput" v-model="form.model" class="tx" maxlength="200" placeholder="例如 claude-sonnet-4 / gpt-5" autocomplete="off">
          </label>

          <label class="field">
            <span class="field-l">Base URL</span>
            <input v-model="form.baseUrl" class="tx" placeholder="默认官方地址" autocomplete="off">
          </label>

          <label class="field">
            <span class="field-l">API Key</span>
            <input v-model="form.apiKey" class="tx" type="password" :placeholder="keyPlaceholder" autocomplete="new-password">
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
            <span v-if="unlimited && form.provider === 'anthropic'" class="field-h">Anthropic 按 64000 发送</span>
          </div>

          <div class="field">
            <span class="field-l">上下文长度</span>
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
          </div>

          <label class="field">
            <span class="field-l">网页搜索</span>
            <div class="inline-row">
              <input v-model="tavilyKey" class="tx" type="password" :placeholder="tavilyPlaceholder" :disabled="clearTavily" autocomplete="new-password">
              <button
                v-if="searchInfo?.source === 'file'"
                type="button"
                class="pchip"
                :class="{ on: clearTavily }"
                @click="clearTavily = !clearTavily; tavilyKey = ''">
                清除
              </button>
            </div>
            <span class="field-h">默认使用 Tavily；没有 Key 或 Tavily 不可用时自动回退到 Bing</span>
          </label>

          <label class="field">
            <span class="field-l">搜索代理</span>
            <input v-model="searchProxy" class="tx" placeholder="例如 http://127.0.0.1:7897，留空则直连" autocomplete="off">
            <span class="field-h">只用于网页搜索（Tavily 与 Bing），不影响模型请求。国内访问 Tavily 通常需要代理</span>
          </label>

          <div v-if="probing" class="probe">正在测试…</div>
          <div v-else-if="probeResult?.ok" class="probe ok">
            <b>可用</b>
            <span v-if="probeResult.model">{{ probeResult.model }}</span>
            <span>{{ probeLine }}</span>
            <span v-if="probeResult.reply">回复：{{ probeResult.reply }}</span>
          </div>
          <div v-else-if="probeResult" class="probe err">
            <b>不可用</b>
            <span>{{ probeResult.error.message }}<template v-if="probeResult.error.status">（HTTP {{ probeResult.error.status }}）</template></span>
            <span v-if="probeResult.error.hint">{{ probeResult.error.hint }}</span>
            <pre v-if="probeResult.error.detail" class="sys-detail">{{ probeResult.error.detail }}</pre>
          </div>
          <div v-if="error" class="q-err">{{ error }}</div>
          <div v-if="running" class="field-h">任务运行中，暂不可修改。</div>

          <footer class="dlg-foot">
            <button type="button" class="btn probe-btn" :disabled="!canProbe" @click="probe">{{ probing ? '测试中…' : '测试连接' }}</button>
            <button type="button" class="btn" @click="emit('close')">取消</button>
            <button type="submit" class="btn pri" :disabled="!canSave">{{ saving ? '正在保存…' : '保存并生效' }}</button>
          </footer>
        </form>
      </div>
    </Transition>
  </Teleport>
</template>
