<script setup>
import { computed, onMounted, ref, shallowRef, watch } from 'vue'
import { campusDay, campusRows, filterCampus } from '../campus'
import { getJson } from '../api'

const emit = defineEmits(['close', 'settings'])
const dialog = ref(null)
const pages = { chats: '聊天', memory: '记忆', campus: '校园看板' }
const tabs = { all: '全部', today: '今天', tomorrow: '明天', courses: '课表', tasks: '待办' }
const page = ref('chats')
const tab = ref('all')
const keyword = ref('')
const term = computed(() => keyword.value.trim().toLowerCase())
const limit = ref(30)
const scroll = ref(null)
const snapshot = shallowRef(null)
const failed = ref(false)
const now = ref(new Date())
const campus = computed(() => page.value === 'campus')
const archive = computed(() => snapshot.value?.archive)
const board = computed(() => snapshot.value?.board)
const today = computed(() => campusDay(board.value?.timezone, now.value))
const updated = computed(() => {
  const date = new Date(snapshot.value?.updated_at)
  return Number.isFinite(date.getTime()) ? date.toLocaleString('zh-CN', { hour12: false }) : ''
})

onMounted(() => dialog.value.showModal())
watch(page, () => { keyword.value = ''; tab.value = 'all' })
watch([page, tab, term], () => {
  limit.value = 30
  if (scroll.value) scroll.value.scrollTop = 0
})
watch(campus, (isBoard, _, onCleanup) => {
  let stopped = false
  let timer
  failed.value = false
  snapshot.value = null
  async function refresh() {
    try {
      const value = await getJson(isBoard ? '/api/relay/campus' : '/api/relay/archive')
      if (stopped) return
      snapshot.value = value
      now.value = new Date()
      failed.value = false
    } catch {
      if (!stopped) {
        snapshot.value = null
        failed.value = true
      }
    } finally {
      if (!stopped) timer = setTimeout(refresh, 10000)
    }
  }
  onCleanup(() => { stopped = true; clearTimeout(timer) })
  refresh()
}, { immediate: true })

const cards = computed(() => board.value ? campusRows(board.value, today.value) : [])
const rows = computed(() => {
  if (campus.value) return filterCampus(cards.value, tab.value, today.value, term.value)
  const data = archive.value
  if (!data) return []
  const matches = text => text.toLowerCase().includes(term.value)
  if (page.value === 'memory') {
    const items = data.skills.map((skill, index) => ({
      id: index, title: skill.name, label: '示教技能', meta: skill.trigger,
      lines: [...skill.steps.map((step, i) => (i + 1) + '. ' + step), skill.notes].filter(Boolean)
    }))
    if (data.profile) items.unshift({ id: 'profile', title: '个人记忆', meta: data.profile, lines: [] })
    return items.filter(row => [row.title, row.meta, ...row.lines].some(matches))
  }
  return data.chats.flatMap(({ id, messages }) => {
    const hit = term.value ? messages.find(m => matches(m.text)) : messages.at(-1)
    if (!hit) return []
    const start = Math.max(0, hit.text.toLowerCase().indexOf(term.value) - 25)
    const preview = hit.text.slice(start, start + 100)
    return [{ id, messages, title: messages[0].text.slice(0, 60), label: messages.length + ' 条消息',
      meta: (start ? '…' : '') + preview + (start + preview.length < hit.text.length ? '…' : '') }]
  })
})
</script>

<template>
  <dialog ref="dialog" class="phone-data" aria-labelledby="phone-data-title" @close="emit('close')">
    <header>
      <h2 id="phone-data-title">手机数据</h2>
      <span class="grow">只读</span>
      <button class="link" @click="emit('settings')">连接设置</button>
      <button class="ib" aria-label="关闭手机数据" @click="dialog.close()">✕</button>
    </header>
    <nav aria-label="手机数据分类">
      <button v-for="(label, key) in pages" :key="key" :aria-pressed="page === key" @click="page = key">{{ label }}</button>
    </nav>
    <p v-if="failed" class="none" role="alert">读取失败，稍后自动重试</p>
    <p v-else-if="!snapshot" class="none" role="status">正在读取手机数据…</p>
    <div v-else-if="!archive && !board" class="phone-empty">
      <h3>还没有收到{{ campus ? '校园看板' : '聊天与记忆' }}</h3>
      <p>配对电脑后，在手机设置中选择「{{ campus ? '开启看板同步' : '同步聊天与记忆' }}」，并开启电脑桥接。</p>
      <button class="btn pri" @click="emit('settings')">打开手机转交</button>
    </div>
    <template v-else>
      <div class="phone-query">
        <input v-model="keyword" type="search" :aria-label="'搜索' + pages[page]" :placeholder="'搜索' + pages[page]" />
        <div v-if="campus" class="phone-tabs">
          <button v-for="(label, key) in tabs" :key="key" :aria-pressed="tab === key"
            :disabled="!today && ['today','tomorrow'].includes(key)" @click="tab = key">{{ label }}</button>
        </div>
      </div>
      <div ref="scroll" class="phone-scroll">
        <p v-if="!rows.length" class="none">{{ term ? '没有匹配的记录' : '暂无' + (campus && tab !== 'all' ? tabs[tab] + '的安排' : pages[page] + '记录') }}</p>
        <article v-for="row in rows.slice(0, limit)" :key="page + ':' + row.id">
          <div class="phone-row">
            <strong>{{ row.title }}</strong>
            <span v-if="row.completed" class="phone-done">已完成</span>
            <span v-else-if="row.label">{{ row.label }}</span>
          </div>
          <p v-if="row.meta" class="phone-meta">{{ row.meta }}</p>
          <details v-if="row.messages || row.lines?.length">
            <summary>{{ row.messages ? '查看对话' : '查看详情' }}</summary>
            <div v-for="(message, index) in row.messages" :key="index" class="phone-message">
              <b>{{ message.role === 'user' ? '我' : '手机助手' }}</b>
              <p>{{ message.text }}</p>
            </div>
            <p v-for="(line, index) in row.lines" :key="index">{{ line }}</p>
          </details>
        </article>
        <button v-if="rows.length > limit" class="more-btn" @click="limit += 30">加载更多</button>
      </div>
      <footer>
        <span>{{ rows.length }} 项</span>
        <span>上次同步 {{ updated }}{{ board ? ' · 手机时区 ' + board.timezone : '' }}</span>
      </footer>
    </template>
  </dialog>
</template>
