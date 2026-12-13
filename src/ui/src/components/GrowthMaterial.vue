<script setup>
import { computed, ref } from 'vue'
import GrowthIcon from './GrowthIcon.vue'
import { postJson } from '../api'
import { kinds } from '../growthReport'

const emit = defineEmits(['draft'])
const material = ref('')
const rows = ref(null)
const busy = ref(false)
const error = ref('')
const selected = computed(() => rows.value?.filter(row => row.selected) ?? [])
const valid = computed(() => selected.value.length > 0 && selected.value.every(row => row.date && row.content.trim()))

function clearPreview() {
  rows.value = null
  error.value = ''
}

async function readFile(event) {
  const file = event.target.files?.[0]
  if (!file) return
  event.target.value = ''
  clearPreview()
  busy.value = true
  try {
    if (!/\.(txt|md|csv)$/i.test(file.name)) throw new Error('请选择 TXT、Markdown 或 CSV 文件')
    if (file.size > 48000) throw new Error('文件过大，请粘贴需要整理的片段')
    const text = new TextDecoder('utf-8', { fatal: true }).decode(await file.arrayBuffer())
    if (!text.trim() || text.includes('\0')) throw new Error('请使用非空的 UTF-8 文本文件')
    material.value = text
  } catch (e) {
    error.value = e instanceof TypeError ? '文件需要使用 UTF-8 编码' : e.message
  } finally {
    busy.value = false
  }
}

async function preview() {
  clearPreview()
  busy.value = true
  try {
    const result = await postJson('/api/growth/preview', { text: material.value })
    rows.value = result.events.map(row => {
      // 摘要可能省掉技术名。只补上在原文出现过的技能，仍由用户逐项核对。
      const names = (row.skills ?? []).map(skill => skill.name.trim()).filter(name =>
        row.evidence.toLowerCase().includes(name.toLowerCase()) &&
        !row.content.toLowerCase().includes(name.toLowerCase()))
      const detail = names.length ? row.content + '（' + [...new Set(names)].join('、') + '）' : row.content
      return { ...row, content: detail.length <= 300 ? detail : row.evidence, selected: false }
    })
  } catch (e) {
    error.value = e.message
  } finally {
    busy.value = false
  }
}

function draft() {
  if (!valid.value) return
  const lines = selected.value.map(row => row.date + ' ' + row.content.trim())
  emit('draft', ['以下是我本人确认的经历：', ...lines, '请整理到成长档案。'].join('\n'))
}
</script>

<template>
  <section class="growth-form growth-sheet growth-material">
    <h3><GrowthIcon name="material" />从材料整理经历</h3>
    <form @submit.prevent="preview">
      <label>选择 UTF-8 文件（TXT、MD、CSV）
        <input type="file" accept=".txt,.md,.csv" :disabled="busy" @change="readFile" />
      </label>
      <label>核对材料或粘贴文字
        <textarea v-model="material" rows="5" :disabled="busy" @input="clearPreview"
          placeholder="粘贴简历、证书或成绩单中的相关片段"></textarea>
      </label>
      <p :class="{ 'growth-warning': material.length > 12000 }">{{ material.length }} / 12000 字 · 请移除隐私信息。预览时会将上方文字发送给当前模型，不写入档案。</p>
      <button class="btn" :disabled="busy || !material.trim() || material.length > 12000">
        {{ busy ? '正在处理…' : '预览经历' }}
      </button>
    </form>
    <p v-if="error" role="alert" class="growth-warning">{{ error }}</p>
    <p v-if="rows && !rows.length" role="status">未提取到明确经历。可以补充日期和本人负责的内容。</p>
    <template v-if="rows?.length">
      <p role="status">请核对日期和事实。只有勾选的日期和描述会填入草稿，发送后才开始入账。</p>
      <div v-for="(row, i) in rows" :key="i" class="growth-candidate">
        <label><input type="checkbox" v-model="row.selected" />{{ kinds[row.kind] }} · {{ row.date }}</label>
        <blockquote>原文“{{ row.evidence }}”</blockquote>
        <input type="date" aria-label="经历日期" v-model="row.date" />
        <textarea aria-label="经历描述" rows="2" maxlength="300" v-model="row.content"></textarea>
      </div>
      <button class="btn pri" :disabled="!valid" @click="draft">填入对话框（{{ selected.length }}）</button>
    </template>
  </section>
</template>
