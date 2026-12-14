<script setup>
import { watch, onBeforeUnmount, ref, shallowRef } from 'vue'
import { shareInfo, shareFile } from '../api'

const props = defineProps({ context: { type: String, required: true }, disabled: Boolean })
const dialog = ref(null)
const picker = ref(null)
const generation = ref('')
const busy = ref(false)
const file = shallowRef(null)
const preview = ref('')
const status = ref('')
const error = ref('')
let tracking = 0
let timer
let request = 0

const selectedGeneration = ref('')

watch(() => props.disabled, async (disabled, _, invalidate) => {
  if (disabled) return
  let active = true
  invalidate(() => { active = false })
  try {
    const info = await shareInfo(props.context)
    if (active) generation.value = info.generation ?? ''
  } catch {
    if (active) generation.value = ''
  }
}, { immediate: true })

function openDialog() {
  selectedGeneration.value = generation.value
  dialog.value.showModal()
}

function clear() {
  request++
  if (preview.value) URL.revokeObjectURL(preview.value)
  preview.value = ''
  file.value = null
  error.value = ''
  busy.value = false
  if (picker.value) picker.value.value = ''
}

onBeforeUnmount(() => {
  clearTimeout(timer)
  clear()
})

function choose(event) {
  const selected = event.target.files?.[0]
  if (!selected) return
  clear()
  if (selected.size > 16 * 1024 * 1024) error.value = '文件超过 16 MiB'
  else file.value = selected
}

async function card(period) {
  clear()
  const current = request
  busy.value = true
  try {
    const response = await fetch('/api/growth/card?period=' + period, { cache: 'no-store' })
    if (!response.ok) throw new Error('生成失败，请检查成长档案与本机字体')
    const blob = await response.blob()
    if (current !== request) return
    const label = period === 'week' ? '成长周报' : '学期总结'
    const stamp = new Date().toISOString().slice(0, 19).replaceAll(':', '-') + 'Z'
    file.value = new File([blob], label + '-' + stamp + '.png', { type: 'image/png' })
    preview.value = URL.createObjectURL(blob)
  } catch (err) {
    if (current === request) error.value = err.message
  } finally {
    if (current === request) busy.value = false
  }
}

async function track(id, attempt = 0, token = ++tracking) {
  if (!dialog.value) return
  try {
    const result = await shareInfo(props.context, id)
    if (tracking !== token) return
    status.value = { pending: '等待同步，桥接联网后自动发送', sent: '已发送，手机可在 3 天内下载',
      paused: '投递已暂停，请检查手机转交设置', detached: '绑定已变更，文件未发送' }[result.status]
    if (result.status !== 'pending') return
  } catch {
    if (tracking !== token) return
    status.value = '已入队，暂时无法查询进度'
  }
  if (attempt < 30 && dialog.value) timer = setTimeout(() => track(id, attempt + 1, token), 2000)
}

async function send() {
  if (!file.value || busy.value || props.disabled) return
  busy.value = true
  error.value = ''
  try {
    const { id } = await shareFile(props.context, selectedGeneration.value, file.value)
    clearTimeout(timer)
    dialog.value?.close()
    status.value = '已加入发送队列'
    void track(id)
  } catch (err) {
    error.value = err.message
  } finally {
    busy.value = false
  }
}
</script>

<template>
  <button v-if="generation" class="ghost" :disabled="disabled" @click="openDialog">发到手机</button>
  <dialog ref="dialog" class="phone-share" aria-labelledby="share-title" @close="clear" @cancel="busy && $event.preventDefault()">
    <h3 id="share-title">发送到手机上的这条对话</h3>
    <p class="field-h">单个文件不超过 16 MiB，下载链接保留 3 天。</p>
    <div class="inline-row">
      <input ref="picker" type="file" hidden @change="choose">
      <button class="btn" :disabled="busy" @click="picker.click()">选择文件</button>
      <button class="btn" :disabled="busy" @click="card('week')">成长周报</button>
      <button class="btn" :disabled="busy" @click="card('term')">学期图卡</button>
    </div>
    <img v-if="preview" :src="preview" alt="即将发送的成长图卡">
    <p v-if="file">{{ file.name }} · {{ Math.ceil(file.size / 1024) }} KB</p>
    <p v-if="error" role="alert" class="q-err">{{ error }}</p>
    <p v-if="status" class="field-h" role="status">{{ status }}</p>
    <div class="inline-row">
      <span class="grow"></span>
      <button class="btn" :disabled="busy" @click="dialog.close()">取消</button>
      <button class="btn pri" :disabled="disabled || busy || !file" @click="send">{{ busy ? '处理中…' : '确认发送' }}</button>
    </div>
  </dialog>
  <button v-if="status" class="share-notice" role="status" @click="status = ''">{{ status }}</button>
</template>
