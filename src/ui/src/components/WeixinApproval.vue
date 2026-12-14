<script setup>
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue'
import { getJson, postJson } from '../api'
import ApprovalCard from './ApprovalCard.vue'

const props = defineProps({ id: { type: String, required: true } })
const emit = defineEmits(['done'])
const dialog = ref(null)
const request = ref(null)
const error = ref('')
let retry

async function load() {
  try {
    const { approval } = await getJson('/api/weixin')
    if (!dialog.value || approval?.id !== props.id) return
    request.value = { ...approval, source: 'weixin', submitting: false }
    await nextTick()
    dialog.value?.showModal()
  } catch {
    if (dialog.value) retry = setTimeout(load, 1500)
  }
}

async function decide(approved) {
  if (!request.value || request.value.submitting) return
  request.value.submitting = true
  error.value = ''
  try {
    await postJson('/api/weixin', { action: 'decide', id: props.id, approved })
    dialog.value?.close()
    emit('done')
  } catch (err) {
    request.value.submitting = false
    error.value = err.message
  }
}

onMounted(load)
onBeforeUnmount(() => {
  clearTimeout(retry)
  dialog.value?.close()
})
</script>

<template>
  <dialog ref="dialog" class="wx-approval" aria-label="微信命令审批" @keydown.stop @cancel.prevent="decide(false)">
    <!-- 打开时不聚焦允许按钮，避免正在打字时误按回车。 -->
    <div autofocus tabindex="-1">
      <ApprovalCard v-if="request" :msg="request" @decide="decide" />
      <p v-if="error" class="q-err" role="alert">{{ error }}</p>
    </div>
  </dialog>
</template>
