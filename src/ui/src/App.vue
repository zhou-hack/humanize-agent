<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import SideBar from './components/SideBar.vue'
import ChatPane from './components/ChatPane.vue'
import TraceDrawer from './components/TraceDrawer.vue'
import SearchModal from './components/SearchModal.vue'
import SettingsDialog from './components/SettingsDialog.vue'
import ToastMessage from './components/ToastMessage.vue'
import { useAgentRun } from './composables/useAgentRun'
import { useHistory, baseName, formatDay } from './composables/useHistory'
import { useTheme } from './composables/useTheme'
import { useToast } from './composables/useToast'

const {
  msgs, steps, tokens, status, running, newChatBusy, effort, model, mode, modeBusy,
  workspace, defaultWorkspace, liveTitle,
  initialize, setMode, run, stop, decide, answerQuestion, changeWorkspace, newChatIn
} = useAgentRun()
const history = useHistory()
const { toggleTheme } = useTheme()
const { text: toastText, show: showToast } = useToast()

const sideClosed = ref(window.matchMedia('(max-width:860px)').matches)
const traceOpen = ref(false)
const searchOpen = ref(false)
const settingsOpen = ref(false)
const firstRun = ref(false)
const chatPane = ref(null)

const hasLive = computed(() => msgs.value.length > 0 || running.value)
const viewingHistory = computed(() => history.selected.value !== null)
const view = computed(() => viewingHistory.value ? 'history' : hasLive.value ? 'chat' : 'home')
const activeId = computed(() => viewingHistory.value ? history.selected.value.id : hasLive.value ? 'live' : '')

const normalize = (path) => (path ?? '').replace(/[\\/]+$/, '').toLowerCase()

const title = computed(() => {
  if (view.value === 'history') {
    const item = history.selected.value
    return `${item.title || '未命名对话'} · ${baseName(item.workspace)}`
  }
  if (view.value === 'chat') return `${liveTitle.value} · ${baseName(workspace.value)}`
  return ''
})
const shownMsgs = computed(() => view.value === 'history' ? history.messages.value : msgs.value)

const workspaces = computed(() => {
  const seen = new Map()
  const add = (path, isDefault = false) => {
    if (!path) return
    const key = normalize(path)
    const existing = seen.get(key)
    if (existing) existing.isDefault ||= isDefault
    else seen.set(key, { name: baseName(path), path, isDefault })
  }
  add(defaultWorkspace.value, true)
  add(workspace.value)
  for (const item of history.conversations.value) add(item.workspace)
  return [...seen.values()]
})

const groups = computed(() => {
  const map = new Map()
  const ensure = (path) => {
    const key = path ? normalize(path) : '__unknown__'
    if (!map.has(key)) {
      map.set(key, {
        key, path: path || '', name: baseName(path), items: [],
        isCurrent: Boolean(path) && key === normalize(workspace.value),
        latest: 0
      })
    }
    return map.get(key)
  }
  ensure(workspace.value)
  for (const conversation of history.sortedConversations.value) {
    const group = ensure(conversation.workspace)
    group.latest = Math.max(group.latest, conversation.last_message_at)
    group.items.push({
      id: conversation.id,
      title: conversation.title || '未命名对话',
      time: formatDay(conversation.last_message_at),
      live: false,
      conversation
    })
  }
  if (hasLive.value) {
    const group = ensure(workspace.value)
    group.items.unshift({ id: 'live', title: liveTitle.value || '新对话', live: true })
    group.latest = Date.now()
  }
  return [...map.values()].sort((a, b) =>
    (b.isCurrent - a.isCurrent) || (!a.path - !b.path) || (b.latest - a.latest)
  )
})

const composerProps = computed(() => ({
  running: running.value,
  busy: newChatBusy.value,
  mode: mode.value,
  modeBusy: modeBusy.value,
  workspace: workspace.value,
  workspaces: workspaces.value,
  effort: effort.value,
  modelName: model.value
}))

async function guard(action, failure) {
  try {
    return await action()
  } catch (error) {
    showToast(`${failure}：${error.message}`)
    return undefined
  }
}

onMounted(async () => {
  window.addEventListener('keydown', onShortcut)
  await guard(initialize, '连接 Agent 失败')
  if (!model.value) {
    firstRun.value = true
    settingsOpen.value = true
  }
  await history.load()
})
onBeforeUnmount(() => window.removeEventListener('keydown', onShortcut))

function onShortcut(event) {
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    searchOpen.value = !searchOpen.value
  }
}

watch(running, (value, previous) => {
  if (previous && !value) void history.load()
})
watch(hasLive, (value) => {
  if (!value) traceOpen.value = false
})

function focusSoon() {
  setTimeout(() => chatPane.value?.focus(), 0)
}

async function handleSend(text) {
  history.close()
  await guard(() => run(text), '发送失败')
}

async function startNew(path) {
  history.close()
  if (!hasLive.value) {
    if (path && normalize(path) !== normalize(workspace.value)) {
      await guard(() => changeWorkspace(path), '切换工作区失败')
    }
    focusSoon()
    return
  }
  const ok = await guard(() => newChatIn(path), '新建对话失败，当前对话未归档')
  if (ok) {
    showToast('记忆已保存，当前对话已归档')
    await history.load()
    focusSoon()
  }
}

async function forkFromHistory() {
  const source = history.selected.value
  if (!source) return
  await startNew(source.workspace || undefined)
  if (history.selected.value) return
  await nextTick()
  const name = source.title || '未命名对话'
  chatPane.value?.fill(`请先用 get_conversation 读取历史对话「${name}」（id: ${source.id}），基于它继续：`)
}

async function openHistory(conversation) {
  if (running.value) {
    showToast('任务运行期间不能查看历史对话')
    return
  }
  searchOpen.value = false
  await history.open(conversation)
}

function openLive() {
  history.close()
}

async function handleWorkspace(path) {
  await guard(() => changeWorkspace(path), '切换工作区失败')
}

async function handleMode(next) {
  await guard(() => setMode(next), '切换权限失败')
}

function onSettingsSaved(view) {
  model.value = view.model
  firstRun.value = false
  showToast('模型配置已保存并生效')
}

async function handleRename({ conversation, title: next }) {
  await guard(() => history.rename(conversation, next), '重命名失败')
}

async function handleRemove(conversation) {
  if (await guard(() => history.remove(conversation), '删除失败') !== undefined) {
    showToast('已删除历史对话')
  }
}
</script>

<template>
  <div
    class="app"
    :data-side="sideClosed ? 'closed' : 'open'"
    :data-trace="traceOpen && view === 'chat' ? 'open' : 'closed'">
    <aside class="side">
      <SideBar
        :groups="groups"
        :active-id="activeId"
        :running="running"
        :busy="newChatBusy"
        :sort="history.sort.value"
        :loading="history.loading.value"
        :has-more="Boolean(history.nextBefore.value)"
        :error="history.error.value"
        @new-chat="startNew()"
        @new-in="startNew"
        @search="searchOpen = true"
        @collapse="sideClosed = true"
        @open="openHistory"
        @open-live="openLive"
        @rename="handleRename"
        @remove="handleRemove"
        @sort="history.setSort"
        @theme="toggleTheme"
        @settings="settingsOpen = true"
        @more="history.load({ append: true })"
        @retry="history.load()" />
    </aside>

    <ChatPane
      ref="chatPane"
      :view="view"
      :title="title"
      :msgs="shownMsgs"
      :side-closed="sideClosed"
      :trace-open="traceOpen"
      :history-loading="history.messagesLoading.value"
      :history-error="history.messagesError.value"
      :history-has-more="history.messagesHasMore.value"
      :composer="composerProps"
      @send="handleSend"
      @stop="stop"
      @decide="decide"
      @answer="answerQuestion"
      @open-side="sideClosed = false"
      @toggle-trace="traceOpen = !traceOpen"
      @fork="forkFromHistory"
      @update:mode="handleMode"
      @update:effort="value => effort = value"
      @select-workspace="handleWorkspace"
      @history-more="history.loadMessages(true)"
      @history-retry="history.loadMessages(false)" />

    <aside class="trace">
      <TraceDrawer :steps="steps" :status="status" :tokens="tokens" @close="traceOpen = false" />
    </aside>

    <SearchModal
      :open="searchOpen"
      :conversations="history.conversations.value"
      :has-more="Boolean(history.nextBefore.value)"
      :loading="history.loading.value"
      @close="searchOpen = false"
      @open="openHistory"
      @more="history.load({ append: true })" />
    <SettingsDialog
      :open="settingsOpen"
      :running="running"
      :first-run="firstRun"
      @close="settingsOpen = false"
      @saved="onSettingsSaved" />
    <ToastMessage :text="toastText" />
  </div>
</template>
