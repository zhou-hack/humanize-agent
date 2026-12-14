<script setup>
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue'
import EncoLogo from './EncoLogo.vue'
import WeixinPanel from './WeixinPanel.vue'
import RelayPanel from './RelayPanel.vue'
import {
  getLlmSettings, getSearchSettings, getTeamSettings, probeLlmSettings,
  saveLlmSettings, saveSearchSettings, saveTeamSettings
} from '../api'

const props = defineProps({ tab: String, running: Boolean, firstRun: Boolean })
const emit = defineEmits(['close', 'saved', 'relay-changed', 'navigate', 'notice'])
const sections = [
  { id: 'model', title: '模型设置', icon: 'M12 2 3 7v10l9 5 9-5V7z M3 7l9 5 9-5 M12 12v10' },
  { id: 'search', title: '网页搜索', icon: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0 M15 15l6 6' },
  { id: 'weixin', title: '微信', icon: 'M10 16H8l-4 2 1-3a7 7 0 0 1-3-5c0-4 4-7 8-7s8 3 8 7 M22 15a6 5 0 1 0-6 5l4 1-1-2a6 5 0 0 0 3-4Z' },
  { id: 'relay', title: '手机转交', icon: 'M7 2h10a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2 M11 18h2' }
]
const heading = ref(null)
watch(() => props.tab, async () => {
  await nextTick()
  heading.value?.focus({ preventScroll: true })
  heading.value?.closest('main')?.scrollTo(0, 0)
}, { immediate: true })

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
const searchError = ref('')

// 团队：成员模型档案。主表单编辑的是主管档案，这里管理其它档案。
const team = ref(null)
const teamBusy = ref(false)
const teamError = ref('')
const teamProbe = ref(null)
const probingId = ref('')
const adding = ref(false)
const armedId = ref('')
const draft = reactive({
  provider: 'anthropic', model: '', baseUrl: '', apiKey: '', apiMode: 'responses', maxTokens: 4096,
  tier: 'standard', notes: '', inputPrice: '', outputPrice: ''
})
const memberProfiles = computed(() =>
  (team.value?.profiles ?? []).filter((profile) => profile.id !== team.value?.leadProfile)
)
const leadProfile = computed(() =>
  (team.value?.profiles ?? []).find((profile) => profile.id === team.value?.leadProfile) ?? null
)

// 档案信息：档位、擅长和单价，写给主管派活时参考；单价只用来估算费用
const TIERS = [
  { id: 'cheap', label: '便宜' },
  { id: 'standard', label: '标准' },
  { id: 'strong', label: '强' }
]
const editingId = ref('')
const edit = reactive({ tier: 'standard', notes: '', inputPrice: '', outputPrice: '' })
const editingProfile = computed(() => (team.value?.profiles ?? []).find((profile) => profile.id === editingId.value) ?? null)

/** 单价输入框的值转成提交的数：留空表示没填。 */
function priceValue(value) {
  const text = String(value ?? '').trim()
  return text === '' ? null : Number(text)
}

function profileMeta(profile) {
  const tier = TIERS.find((item) => item.id === profile.tier)?.label ?? ''
  const price = profile.inputPrice !== null && profile.outputPrice !== null
    ? ` · $${profile.inputPrice}/$${profile.outputPrice} 每百万 token`
    : ''
  return `${profile.provider === 'openai' ? 'OpenAI' : 'Anthropic'}${profile.id === team.value?.leadProfile ? '' : ` · ${tier}档`}${price}`
}
const canAdd = computed(() => draft.model.trim().length > 0 && draft.apiKey.trim().length > 0)

const keyPlaceholder = computed(() => {
  if (info.value?.apiKeyHint && info.value.provider === form.provider) {
    return `已保存 ${info.value.apiKeyHint}，留空则保持不变`
  }
  return form.provider === 'openai' ? 'sk-…' : 'sk-ant-…'
})
const canSave = computed(() => !props.running && !saving.value && !probing.value && !loading.value && form.model.trim().length > 0)
const canProbe = computed(() => !props.running && !probing.value && !saving.value && !loading.value && form.model.trim().length > 0)

// 改动表单后，上一次的探测结果就不再适用
watch(form, () => { probeResult.value = null })

onMounted(async () => {
  loading.value = true
  try {
    searchInfo.value = await getSearchSettings().catch(err => {
      searchError.value = err.message
      return null
    })
    searchProxy.value = searchInfo.value?.proxy ?? ''
    // team.value = await getTeamSettings().catch(() => null)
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
})

async function save() {
  if (!canSave.value) return
  saving.value = true
  error.value = ''
  try {
    const view = await saveLlmSettings(payload())
    info.value = view
    form.apiKey = ''
    if (props.firstRun) emit('close')
    emit('saved', view)
  } catch (err) {
    error.value = err.message
  } finally {
    saving.value = false
  }
}

async function saveSearch() {
  if (saving.value || loading.value || props.running) return
  saving.value = true
  searchError.value = ''
  try {
    const typed = tavilyKey.value.trim()
    const update = {}
    if (typed || clearTavily.value) update.tavilyApiKey = clearTavily.value ? '' : typed
    if (searchProxy.value.trim() !== (searchInfo.value?.proxy ?? '')) update.proxy = searchProxy.value.trim()
    if (Object.keys(update).length) searchInfo.value = await saveSearchSettings(update)
    tavilyKey.value = ''
    clearTavily.value = false
    emit('notice', '搜索设置已保存')
  } catch (err) {
    searchError.value = err.message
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

// ---------- 成员模型档案 ----------

/** 由模型名生成档案 id（小写字母、数字和连字符），与已有 id 冲突时加序号。 */
function profileId(model) {
  const base = model.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'member'
  const ids = new Set((team.value?.profiles ?? []).map((profile) => profile.id))
  if (!ids.has(base)) return base
  for (let n = 2; ; n += 1) {
    const candidate = `${base.slice(0, 32)}-${n}`
    if (!ids.has(candidate)) return candidate
  }
}

function startAdd() {
  draft.provider = form.provider
  draft.apiMode = form.apiMode
  draft.maxTokens = form.maxTokens
  draft.model = ''
  draft.baseUrl = ''
  draft.apiKey = ''
  draft.tier = 'standard'
  draft.notes = ''
  draft.inputPrice = ''
  draft.outputPrice = ''
  editingId.value = ''
  teamProbe.value = null
  teamError.value = ''
  adding.value = true
}

async function saveTeam(patch) {
  teamBusy.value = true
  teamError.value = ''
  try {
    team.value = await saveTeamSettings(patch)
    return true
  } catch (err) {
    teamError.value = err.message
    return false
  } finally {
    teamBusy.value = false
  }
}

async function addProfile() {
  if (!canAdd.value || teamBusy.value) return
  const profiles = [
    ...(team.value?.profiles ?? []).map((profile) => ({ id: profile.id })),
    {
      id: profileId(draft.model.trim()),
      provider: draft.provider,
      model: draft.model.trim(),
      baseUrl: draft.baseUrl.trim(),
      apiKey: draft.apiKey.trim(),
      apiMode: draft.apiMode,
      maxTokens: draft.maxTokens,
      tier: draft.tier,
      notes: draft.notes.trim(),
      inputPrice: priceValue(draft.inputPrice),
      outputPrice: priceValue(draft.outputPrice)
    }
  ]
  if (await saveTeam({ profiles })) {
    adding.value = false
    teamProbe.value = null
  }
}

function startEdit(profile) {
  adding.value = false
  editingId.value = profile.id
  Object.assign(edit, {
    tier: profile.tier,
    notes: profile.notes ?? '',
    inputPrice: profile.inputPrice ?? '',
    outputPrice: profile.outputPrice ?? ''
  })
  teamError.value = ''
}

async function saveEdit() {
  const id = editingId.value
  if (!id || teamBusy.value) return
  const isLead = id === team.value?.leadProfile
  const profiles = (team.value?.profiles ?? []).map((profile) => profile.id === id
    ? {
        id,
        ...(isLead ? {} : { tier: edit.tier }),
        notes: edit.notes.trim(),
        inputPrice: priceValue(edit.inputPrice),
        outputPrice: priceValue(edit.outputPrice)
      }
    : { id: profile.id })
  if (await saveTeam({ profiles })) editingId.value = ''
}

// 删除要点两次：第一次只是进入确认状态
async function removeProfile(id) {
  if (armedId.value !== id) {
    armedId.value = id
    setTimeout(() => { if (armedId.value === id) armedId.value = '' }, 3000)
    return
  }
  armedId.value = ''
  const profiles = (team.value?.profiles ?? []).filter((profile) => profile.id !== id).map((profile) => ({ id: profile.id }))
  await saveTeam({ profiles })
}

function describeProbe(name, result) {
  if (!result.ok) return { ok: false, text: `${name} 不可用：${result.error?.message ?? '未知错误'}` }
  const parts = []
  if (result.firstTokenMs !== null) parts.push(`首字 ${seconds(result.firstTokenMs)}`)
  parts.push(`总耗时 ${seconds(result.latencyMs)}`)
  return { ok: true, text: `${name} 可用 · ${parts.join(' · ')}` }
}

async function testProfile(body, key) {
  if (probingId.value) return
  probingId.value = key
  teamProbe.value = null
  teamError.value = ''
  try {
    teamProbe.value = describeProbe(body.model, await probeLlmSettings(body))
  } catch (err) {
    teamProbe.value = { ok: false, text: `${body.model} 不可用：${err.message}` }
  } finally {
    probingId.value = ''
  }
}

const testSaved = (profile) => testProfile({ id: profile.id, model: profile.model }, profile.id)
// 草稿用一次性的 id，保证测的是草稿里填的 Key，而不是某个同名的已有档案
const testDraft = () => testProfile({
  id: `new-${Math.random().toString(36).slice(2, 10)}`,
  provider: draft.provider,
  model: draft.model.trim(),
  baseUrl: draft.baseUrl.trim(),
  apiKey: draft.apiKey.trim(),
  apiMode: draft.apiMode,
  maxTokens: draft.maxTokens
}, 'draft')
</script>

<template>
  <div class="settings-page">
    <aside class="settings-side">
      <div class="settings-top">
        <EncoLogo />
        <button class="settings-back" @click="emit('close')">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M20 12H4m7-7-7 7 7 7"/></svg>
          返回对话
        </button>
      </div>
      <nav aria-label="设置">
        <template v-for="(section, i) in sections" :key="section.id">
          <p v-if="i === 0 || i === 2">{{ i === 0 ? '通用' : '消息渠道' }}</p>
          <button :aria-current="tab === section.id ? 'page' : undefined" :disabled="saving"
            @click="emit('navigate', section.id)">
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round" stroke-linecap="round"><path :d="section.icon"/></svg>
            {{ section.title }}
          </button>
        </template>
      </nav>
    </aside>
    <main>
      <div v-page-motion="tab" class="settings-content">
        <p class="settings-kicker">设置</p>
        <h1 ref="heading" tabindex="-1">{{ sections.find(item => item.id === tab)?.title }}</h1>
        <form v-if="tab === 'model'" class="settings-card" @submit.prevent="save">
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
            <input v-model="form.model" class="tx" maxlength="200" placeholder="例如 claude-sonnet-4 / gpt-5" autocomplete="off">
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

          <div v-if="team" class="field">
            <span class="field-l">成员模型</span>
            <div v-if="leadProfile" class="prow">
              <div class="opt-main">
                <span class="nm">{{ leadProfile.model }}</span>
                <span class="path">主管 · {{ profileMeta(leadProfile) }}</span>
              </div>
              <button type="button" class="link" :disabled="running || teamBusy" @click="startEdit(leadProfile)">信息</button>
            </div>
            <div v-for="p in memberProfiles" :key="p.id" class="prow">
              <div class="opt-main">
                <span class="nm">{{ p.model }}</span>
                <span class="path">{{ profileMeta(p) }} · {{ p.apiKeyHint || '未填 Key' }}</span>
              </div>
              <button type="button" class="link" :disabled="running || teamBusy" @click="startEdit(p)">信息</button>
              <button type="button" class="link" :disabled="running || Boolean(probingId)" @click="testSaved(p)">
                {{ probingId === p.id ? '测试中…' : '测试' }}
              </button>
              <button type="button" class="link danger" :disabled="running || teamBusy" @click="removeProfile(p.id)">
                {{ armedId === p.id ? '确认删除' : '删除' }}
              </button>
            </div>
            <span v-if="!memberProfiles.length" class="field-h">还没有成员模型</span>
            <span class="field-h">不在列表里的模型名沿用主管的协议和 Key；需要换协议或 Key 时在这里添加。</span>

            <div v-if="editingProfile" class="pform">
              <span class="field-h">{{ editingProfile.model }} 的信息（主管派活时参考，单价只用来估算费用）</span>
              <div v-if="editingProfile.id !== team?.leadProfile" class="seg2 compact">
                <button v-for="t in TIERS" :key="t.id" type="button" :class="{ on: edit.tier === t.id }" @click="edit.tier = t.id">
                  {{ t.label }}
                </button>
              </div>
              <input v-model="edit.notes" class="tx" maxlength="500" placeholder="擅长什么，例如：复杂重构、长文档总结" autocomplete="off">
              <div class="inline-row">
                <input v-model="edit.inputPrice" class="tx" type="number" min="0" step="any" placeholder="输入单价 $/百万 token">
                <input v-model="edit.outputPrice" class="tx" type="number" min="0" step="any" placeholder="输出单价 $/百万 token">
              </div>
              <div class="inline-row">
                <span class="grow"></span>
                <button type="button" class="btn" @click="editingId = ''">取消</button>
                <button type="button" class="btn pri" :disabled="teamBusy" @click="saveEdit">保存</button>
              </div>
            </div>

            <div v-if="adding" class="pform">
              <div class="seg2 compact">
                <button
                  v-for="p in PROVIDERS"
                  :key="p.id"
                  type="button"
                  :class="{ on: draft.provider === p.id }"
                  @click="draft.provider = p.id">
                  {{ p.label }}
                </button>
              </div>
              <input v-model="draft.model" class="tx" maxlength="200" placeholder="模型名，例如 claude-sonnet-4" autocomplete="off">
              <input v-model="draft.baseUrl" class="tx" placeholder="Base URL（默认官方地址）" autocomplete="off">
              <input
                v-model="draft.apiKey"
                class="tx"
                type="password"
                :placeholder="draft.provider === 'openai' ? 'sk-…' : 'sk-ant-…'"
                autocomplete="new-password">
              <div v-if="draft.provider === 'openai'" class="seg2 compact">
                <button v-for="m in MODES" :key="m.id" type="button" :class="{ on: draft.apiMode === m.id }" @click="draft.apiMode = m.id">
                  {{ m.label }}
                </button>
              </div>
              <div class="seg2 compact">
                <button v-for="t in TIERS" :key="t.id" type="button" :class="{ on: draft.tier === t.id }" @click="draft.tier = t.id">
                  {{ t.label }}档
                </button>
              </div>
              <input v-model="draft.notes" class="tx" maxlength="500" placeholder="擅长什么（选填），例如：复杂重构、长文档总结" autocomplete="off">
              <div class="inline-row">
                <input v-model="draft.inputPrice" class="tx" type="number" min="0" step="any" placeholder="输入单价 $/百万 token（选填）">
                <input v-model="draft.outputPrice" class="tx" type="number" min="0" step="any" placeholder="输出单价（选填）">
              </div>
              <div class="inline-row">
                <button type="button" class="btn probe-btn" :disabled="!canAdd || Boolean(probingId)" @click="testDraft">
                  {{ probingId === 'draft' ? '测试中…' : '测试连接' }}
                </button>
                <span class="grow"></span>
                <button type="button" class="btn" @click="adding = false">取消</button>
                <button type="button" class="btn pri" :disabled="!canAdd || teamBusy" @click="addProfile">添加</button>
              </div>
            </div>
            <div v-else class="presets">
              <button type="button" class="pchip" :disabled="running" @click="startAdd">＋ 添加成员模型</button>
            </div>

            <div v-if="teamProbe" class="probe" :class="teamProbe.ok ? 'ok' : 'err'">{{ teamProbe.text }}</div>
            <div v-if="teamError" class="q-err">{{ teamError }}</div>
          </div>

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
            <button type="submit" class="btn pri" :disabled="!canSave">{{ saving ? '正在保存…' : '保存并生效' }}</button>
          </footer>
        </form>
        <form v-else-if="tab === 'search'" class="settings-card" @submit.prevent="saveSearch">
          <label class="field">
            <span class="field-l">Tavily API Key</span>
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

          <p v-if="searchError" class="q-err">{{ searchError }}</p>
          <footer class="dlg-foot">
            <button type="submit" class="btn pri" :disabled="loading || saving || running">{{ saving ? '正在保存…' : '保存并生效' }}</button>
          </footer>
        </form>
        <WeixinPanel v-else-if="tab === 'weixin'" />
        <RelayPanel v-else class="settings-card" open @changed="view => emit('relay-changed', view)" />
      </div>
    </main>
  </div>
</template>
