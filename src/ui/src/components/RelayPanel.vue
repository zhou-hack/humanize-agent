<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { getRelay, getRelaySettings, relayAction, saveRelaySettings } from '../api'

const props = defineProps({ open: Boolean })
const emit = defineEmits(['changed'])

const DEFAULT_URL = 'https://my.her3.xyz:9174'
// 桥接运行时每隔多久刷新一次状态
const REFRESH_MS = 1500

const relayUrl = ref('')
const savedUrl = ref('')
const fromEnv = ref(false)
const state = ref(null)
const error = ref('')
const busy = ref('')
const address = ref('')

const loading = ref(false)

const status = computed(() => {
  const view = state.value
  if (!view || !view.running) return { label: '未开启', tone: 'off' }
  if (view.phase === 'pairing') return { label: '等待手机扫码', tone: 'wait' }
  if (view.phase === 'online') return { label: '已连接', tone: 'ok' }
  if (view.phase === 'paused') return { label: '连接中断，正在重试', tone: 'wait' }
  return { label: view.detail || '已停止', tone: 'off' }
})

const pairing = computed(() => {
  const view = state.value
  if (!view || !view.running || view.phase !== 'pairing' || !view.pairing) return null
  return view.pairing
})
const pairingLeft = computed(() => {
  const item = pairing.value
  if (!item) return ''
  const seconds = Math.max(0, Math.round((item.expiresAt - Date.now()) / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
})

const running = computed(() => Boolean(state.value?.running))
const paired = computed(() => Boolean(state.value?.paired))

// 配对码的剩余时间每秒更新；二维码过期后由桥接自动换新的
let clock
watch(() => props.open, async (open, previous, onCleanup) => {
  let cancelled = false
  onCleanup(() => { cancelled = true })
  clearInterval(clock)
  if (!open) { state.value = null; return }
  error.value = ''
  loading.value = true
  try {
    const settings = await getRelaySettings()
    relayUrl.value = settings.url
    savedUrl.value = settings.url
    fromEnv.value = settings.source === 'env'
    address.value = settings.defaultUrl
  } catch (err) {
    error.value = err.message
  } finally {
    loading.value = false
  }
  await refresh()
  if (!cancelled) clock = setInterval(() => { void refresh() }, REFRESH_MS)
}, { immediate: true })
onBeforeUnmount(() => clearInterval(clock))

// 运行中读取最新状态；读不到时保留上一次的状态
async function refresh() {
  try {
    const next = await getRelay()
    const before = state.value
    state.value = next
    // 桥接从不运行变为运行（或反过来）时通知父组件
    if (Boolean(before?.running) !== Boolean(next.running)) emit('changed', next)
    if (before?.paired !== next.paired) emit('changed', next)
  } catch {
    // 读不到状态时保留已有的显示
  }
}

const urlDirty = computed(() => relayUrl.value.trim() !== savedUrl.value)

async function run(label, action) {
  if (busy.value) return
  busy.value = label
  error.value = ''
  try {
    await action()
  } catch (err) {
    error.value = err.message
  } finally {
    busy.value = ''
    await refresh()
  }
}

function saveUrl() {
  return run('save', async () => {
    const view = await saveRelaySettings({ url: relayUrl.value.trim() })
    relayUrl.value = view.url
    savedUrl.value = view.url
    fromEnv.value = view.source === 'env'
    address.value = view.defaultUrl
  })
}

function start() { return run('start', async () => { state.value = await relayAction('start') }) }
function stop() { return run('stop', async () => { state.value = await relayAction('stop') }) }
function unpair() {
  return run('unpair', async () => {
    state.value = await relayAction('unpair')
    emit('changed', state.value)
  })
}
</script>

<template>
  <div class="relay">
    <div class="field">
      <span class="field-l">Agent Relay</span>
      <div class="relay-status">
        <i class="relay-dot" :class="status.tone"></i>
        <span>{{ status.label }}</span>
        <span v-if="paired && !running" class="field-h">已绑定手机，开启后直接连接</span>
        <!-- 配对码显示在二维码旁边；这里只放剩余时间 -->
        <span v-if="pairing" class="field-h">剩余 {{ pairingLeft }}</span>
      </div>

      <div v-if="pairing" class="relay-qr">
        <img :src="`data:image/png;base64,${pairing.qrPngBase64}`" alt="配对二维码">
        <div class="relay-qr-side">
          <b>用 enco 扫码</b>
          <span>或在 enco 里输入配对码 <code>{{ pairing.code }}</code></span>
          <span>配对码 5 分钟内有效，过期后会自动换新的。</span>
        </div>
      </div>

      <div v-if="state?.currentTask" class="relay-task">
        <i class="relay-dot wait"></i>
        <span>正在执行：{{ state.currentTask.title }}</span>
      </div>
      <div v-else-if="state?.lastTask" class="relay-task done">
        <span>上一个任务：{{ state.lastTask.title }}</span>
        <span class="field-h">{{ { completed: '已完成', failed: '失败', cancelled: '已取消' }[state.lastTask.status] || state.lastTask.status }}</span>
      </div>

      <div class="inline-row">
        <input
          v-model="relayUrl"
          class="tx"
          :placeholder="DEFAULT_URL"
          :disabled="running || fromEnv || Boolean(busy)"
          spellcheck="false"
          autocomplete="off">
        <button type="button" class="btn" :disabled="running || fromEnv || !urlDirty || Boolean(busy)" @click="saveUrl">
          保存
        </button>
      </div>
      <span class="field-h">
        <template v-if="fromEnv">地址由环境变量 HUMANIZE_RELAY_URL 指定，不能在这里修改。</template>
        <template v-else>默认 {{ address }}。连接时先把域名解析成 IP，再按 IP 直连。</template>
      </span>

      <div class="relay-actions">
        <button v-if="!running" type="button" class="btn pri" :disabled="Boolean(busy) || loading" @click="start">开启</button>
        <button v-else type="button" class="btn" :disabled="Boolean(busy)" @click="stop">关闭</button>
        <button
          v-if="paired"
          type="button"
          class="link danger"
          :disabled="running || Boolean(busy)"
          @click="unpair">
          解除绑定
        </button>
        <span v-if="state?.running && state.phase === 'online' && !state.currentTask" class="field-h">等待手机发来任务</span>
      </div>
      <div v-if="error" class="q-err">{{ error }}</div>
    </div>
  </div>
</template>
