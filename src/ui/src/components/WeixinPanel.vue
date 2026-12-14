<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import qrcode from 'qrcode-generator'
import { getJson, postJson } from '../api'

const state = ref(null)
const error = ref('')
const busy = ref(false)
const pin = ref('')
const forgetting = ref(false)
const phase = computed(() => state.value?.phase)
const login = computed(() => ['wait', 'loading', 'scanned', 'verify'].includes(phase.value))
const active = computed(() => ['connecting', 'online', 'retry'].includes(phase.value))
const labels = {
  idle: '未绑定', loading: '获取二维码中', wait: '等待扫码', scanned: '已扫码，等待确认',
  verify: '等待验证', ready: '已绑定，未开启', connecting: '正在连接', online: '接收中',
  retry: '重新连接中', expired: '二维码已过期', error: '连接失败'
}
const image = computed(() => {
  const value = state.value?.qr
  if (!value || phase.value !== 'wait') return ''
  if (/^data:image\/(png|jpeg|gif);base64,/.test(value)) return value
  // 二维码在浏览器本地生成，不向第三方发送登录链接。
  const qr = qrcode(0, 'M')
  qr.addData(value)
  qr.make()
  return qr.createDataURL(5, 20)
})

let timer
let sequence = 0
async function refresh(action) {
  if (busy.value) return
  const id = ++sequence
  clearTimeout(timer)
  if (action) busy.value = true
  try {
    const next = action
      ? await postJson('/api/weixin', { action, code: action === 'verify' ? pin.value : undefined })
      : await getJson('/api/weixin')
    if (id !== sequence) return
    state.value = next
    error.value = ''
    if (next.phase !== 'verify') pin.value = ''
    if (action) forgetting.value = false
  } catch (err) {
    error.value = err.message
  } finally {
    if (id === sequence) {
      busy.value = false
      if (active.value || login.value || error.value) {
        timer = setTimeout(() => refresh(), login.value ? 1200 : 3000)
      }
    }
  }
}
onMounted(() => refresh())
onBeforeUnmount(() => { ++sequence; clearTimeout(timer) })
</script>

<template>
  <section class="settings-card wx">
    <header>
      <span class="wx-icon">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
          <path fill-rule="evenodd" d="M2 10a8 7 0 1 1 16-.9A7.5 6.5 0 0 0 9 16.9a9 9 0 0 1-2.4-.5L3 18l1-3.4A7 7 0 0 1 2 10Zm4.3-1.7a1 1 0 1 0 2 0 1 1 0 0 0-2 0Zm5.5 0a1 1 0 1 0 2 0 1 1 0 0 0-2 0ZM10.5 15.5a6.2 5.4 0 1 1 10.6 3.8l.7 2.6-2.8-1.4a6.2 5.4 0 0 1-8.5-5Zm3.1-1.3a.8.8 0 1 0 1.6 0 .8.8 0 0 0-1.6 0Zm4.4 0a.8.8 0 1 0 1.6 0 .8.8 0 0 0-1.6 0Z"/>
        </svg>
      </span>
      <div class="grow">
        <h2>微信 iLink Bot</h2>
        <div class="relay-status" role="status">
          <i class="relay-dot" :class="{ ok: phase === 'online', wait: login || phase === 'connecting' }"></i>
          {{ state?.replying ? '正在回复' : labels[phase] || '读取状态中' }} {{ state?.account }}
        </div>
      </div>
    </header>
    <p v-if="image" class="wx-scan">
      <img :src="image" width="196" height="196" alt="微信绑定二维码">
    </p>
    <form v-else-if="phase === 'verify'" @submit.prevent="refresh('verify')">
      <label class="field-l" for="wx-pin">输入微信上显示的验证码</label>
      <div class="inline-row">
        <input id="wx-pin" v-model="pin" inputmode="numeric" type="password" autocomplete="one-time-code" maxlength="12" class="tx">
        <button class="btn pri" :disabled="busy || !pin">验证</button>
      </div>
    </form>
    <p v-if="error || state?.detail" class="q-err" role="alert">{{ error || state.detail }}</p>
    <div v-if="state" class="relay-actions">
      <button v-if="login || active" class="btn" :disabled="busy" @click="refresh('stop')">{{ login ? '取消绑定流程' : '停止接收' }}</button>
      <template v-else-if="state.paired">
        <button v-if="!forgetting" class="btn pri" :disabled="busy" @click="refresh('start')">开始接收</button>
        <button v-else class="btn" @click="forgetting = false">取消</button>
        <button class="link danger" :disabled="busy" @click="forgetting ? refresh('forget') : forgetting = true">
          {{ forgetting ? '确认移除，保留聊天记录' : '移除本机绑定' }}
        </button>
      </template>
      <button v-else class="btn pri" :disabled="busy" @click="refresh('login')">{{ phase === 'idle' ? '获取绑定二维码' : '重新获取二维码' }}</button>
    </div>
  </section>
</template>
