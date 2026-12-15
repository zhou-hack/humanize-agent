<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import GrowthDialog from './components/GrowthDialog.vue'
import PhoneDataDialog from './components/PhoneDataDialog.vue'
import SideBar from './components/SideBar.vue'
import ChatPane from './components/ChatPane.vue'
import TraceDrawer from './components/TraceDrawer.vue'
import SearchModal from './components/SearchModal.vue'
import SettingsPage from './components/SettingsPage.vue'
import ToastMessage from './components/ToastMessage.vue'
import { useAgentRun } from './composables/useAgentRun'
import { replayAgents, replayChannel } from './teamReplay'
import { useHistory, baseName, formatDay } from './composables/useHistory'
import { useChatPanels } from './composables/useChatPanels'
import { useTheme } from './composables/useTheme'
import { useToast } from './composables/useToast'
import { getJson } from './api'

const {
  life, openLife, closeLife,
  msgs, steps, agents, channel, activeMembers, tokens, status, running, newChatBusy, effort, model, speed, mode, modeBusy,
  workspace, liveTitle, queue, conversationId, restoreConversation, detachConversation, teamMode, teamAvailable, phoneRunning,
 initialize, setMode, setTeamMode, run, rewind, sendNow, stop, decide, answerQuestion, changeWorkspace, newChatIn, resumeChat,
  loadChannel, refreshPhoneRunning, takeReturnedText
} = useAgentRun()
const history = useHistory()
const { toggleTheme } = useTheme()
const { text: toastText, show: showToast } = useToast()

const { sideClosed, traceOpen, drawer, closeDrawer, dispose } = useChatPanels(window.matchMedia('(max-width:860px)'))
const panelRoot = ref(null)
watch(drawer, (panel, previous) => {
  const target = panel ? '.' + panel + ' .ib' : previous === 'side' ? '.head .ib' : '.head .trace-toggle'
  panelRoot.value?.querySelector(target)?.focus({ preventScroll: true })
}, { flush: 'post' })
const growthOpen = ref(false)
const phoneDataOpen = ref(false)
const growthSection = ref('records')
function openGrowth(section = 'records') {
  growthSection.value = section
  growthOpen.value = true
}
const searchOpen = ref(false)
const settingsRoute = () => location.hash.match(/^#\/settings(?:\/(model|search|weixin|relay))?$/)
const settingsTab = ref('')
const settingsOpen = computed(() => Boolean(settingsTab.value))
function openSettings(tab = 'model') {
  const method = settingsOpen.value ? 'replaceState' : 'pushState'
  const state = settingsOpen.value ? window.history.state : { returnToChat: true }
  window.history[method](state, '', '#/settings/' + tab)
  settingsTab.value = tab
}
function closeSettings() {
  settingsTab.value = ''
  if (window.history.state?.returnToChat) window.history.back()
  else window.history.replaceState(null, '', urlId.value ? '#/' + encodeURIComponent(urlId.value) : location.pathname + location.search)
}
watch([settingsOpen, growthOpen, phoneDataOpen, searchOpen, () => history.selected.value?.id], closeDrawer)
const firstRun = ref(false)
const chatPane = ref(null)

const hasLive = computed(() => msgs.value.length > 0 || running.value)
const viewingHistory = computed(() => history.selected.value !== null)
const view = computed(() => viewingHistory.value ? 'history' : hasLive.value ? 'chat' : 'home')
// 历史会话里的团队运行：只读回看成员轨迹与频道消息
const replayRuns = computed(() => viewingHistory.value ? history.team.value : [])
const replayAgentList = computed(() => replayAgents(replayRuns.value))
const replayChannelList = computed(() => replayChannel(replayRuns.value))
const hasReplay = computed(() => replayAgentList.value.length > 0)
const traceShown = computed(() => view.value === 'chat' || (view.value === 'history' && hasReplay.value))
// 群聊界面：多 Agent 模式下的实时对话，或带团队运行记录的历史对话；单 Agent 模式保持原样
const groupView = computed(() => view.value === 'history' ? hasReplay.value : teamMode.value)
const groupAgents = computed(() => view.value === 'history' ? replayAgentList.value : agents.value)
const groupChannel = computed(() => view.value === 'history' ? replayChannelList.value : channel.value)
const activeId = computed(() => viewingHistory.value ? history.selected.value.id : hasLive.value ? 'live' : '')

const normalize = (path) => (path ?? '').replace(/[\\/]+$/, '').toLowerCase()

const title = computed(() => {
  if (view.value === 'history') {
    const item = history.selected.value
    if (item.source === 'weixin') return item.title ? item.title + ' · 微信' : '微信对话'
    return `${item.title || '未命名对话'} · ${baseName(item.workspace)}`
  }
  if (view.value === 'chat') return `${liveTitle.value} · ${baseName(workspace.value)}`
  return ''
})
// 历史消息没有记录生成它的模型，Agent 回复的头部显示当前配置的模型
const historyId = computed(() => history.selected.value?.id)
const visibleLife = computed(() => life.value?.historyId === historyId.value ? life.value : null)
watch([historyId, running], () => {
  if (initialized && life.value && !visibleLife.value && !running.value) closeLife()
})
const shownMsgs = computed(() => {
  const base = view.value !== 'history' ? msgs.value : history.messages.value.map((message) =>
    message.kind === 'agent' ? { ...message, model: message.model || model.value } : message
  )
  const session = visibleLife.value
  return session ? [...base, { kind: 'life-start', id: 'life-' + session.id, session }, ...session.messages] : base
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
  const archive = { key: '__archive__', name: '已归档', archived: true, items: [] }
  let current
  for (const conversation of history.sortedConversations.value) {
    if (hasLive.value && conversation.id === conversationId.value) {
      current = conversation
      continue
    }
    const group = conversation.status === 'closed' ? archive : ensure(conversation.workspace)
    if (!group.archived) group.latest = Math.max(group.latest, conversation.last_message_at)
    group.items.push({
      id: conversation.id,
      title: conversation.title || (conversation.source === 'weixin' ? '微信对话' : '未命名对话'),
      time: formatDay(conversation.last_message_at),
      fromPhone: conversation.source === 'phone',
      live: false,
      conversation
    })
  }
  if (hasLive.value) {
    const group = ensure(workspace.value)
    group.items.unshift({
      id: 'live', title: liveTitle.value || '新对话', live: true,
      conversation: current ?? (conversationId.value ? { id: conversationId.value, status: 'active' } : null)
    })
    group.latest = Date.now()
  }
  const sorted = [...map.values()].sort((a, b) =>
    (b.isCurrent - a.isCurrent) || (!a.path - !b.path) || (b.latest - a.latest)
  )
  if (archive.items.length) sorted.push(archive)
  return sorted
})

const composerProps = computed(() => ({
  running: running.value,
  historyId: history.selected.value?.id,
  busy: newChatBusy.value || (Boolean(life.value) && (running.value || life.value.start))
    || (viewingHistory.value && (running.value || history.messagesLoading.value || Boolean(history.messagesError.value))),
  // 手机发来的任务正在执行时会话被占用，输入框暂时不能发送
  phoneBusy: phoneRunning.value,
  mode: mode.value,
  modeBusy: modeBusy.value,
  workspace: workspace.value,
  effort: effort.value,
  modelName: model.value,
  speed: speed.value,
  // 多 Agent 模式下运行中输入 @成员名 内容 直接进频道
  members: teamMode.value ? activeMembers.value : [],
  conversations: history.sortedConversations.value.slice(0, 50).map(({ id, title }) => ({ id, title }))
}))

async function guard(action, failure) {
  try {
    return await action()
  } catch (error) {
    showToast(`${failure}：${error.message}`)
    return undefined
  }
}

let initialized = false
let historyTimer = undefined
const onHashChange = () => openFromHash()

// URL hash 记录正在查看的历史对话（#/<uuid>），刷新后据此回到该对话
const idFromHash = () => decodeURIComponent(location.hash.replace(/^#\/?/, ''))

// URL 上应有的 id：查看历史时是该历史对话，否则是进行中的当前对话
const urlId = computed(() => viewingHistory.value
  ? history.selected.value.id
  : hasLive.value ? conversationId.value ?? '' : '')

async function openFromHash(initial = false) {
  const route = settingsRoute()
  settingsTab.value = route ? route[1] || 'model' : ''
  if (route) {
    if (initial && conversationId.value && !hasLive.value) {
      await guard(() => restoreConversation(conversationId.value), '恢复对话失败')
    }
    return
  }
  const id = idFromHash()
  // 没有 hash：首次进入默认回到服务端的当前对话
  const target = id || (initial ? conversationId.value ?? '' : '')
  if (!target) {
    if (viewingHistory.value) history.close()
    return
  }
  if (history.selected.value?.id === target || running.value) return
  try {
    if (target === conversationId.value) {
      history.close()
      if (!hasLive.value) await restoreConversation(target)
      return
    }
    if (await history.openById(target) === 'growth') {
      window.history.replaceState(null, '', location.pathname + location.search)
      openGrowth()
    }
  } catch {
    showToast('对话不存在或已被删除')
    history.close()
  }
}

watch(urlId, (id) => {
  if (!initialized || settingsOpen.value || id === idFromHash()) return
  const url = id ? `#/${encodeURIComponent(id)}` : location.pathname + location.search
  window.history.replaceState(null, '', url)
})

async function offerGrowthSetup() {
  if (view.value !== 'home' || settingsOpen.value) return
  const result = await getJson('/api/growth').catch(() => null)
  if (!result || result.events.length || result.pending || result.failed) return
  if (view.value === 'home' && !growthOpen.value && !phoneDataOpen.value && !searchOpen.value && !settingsOpen.value
    && !phoneRunning.value && !document.querySelector('.box-input')?.value) openGrowth()
}

onMounted(async () => {
  window.addEventListener('keydown', onShortcut)
  window.addEventListener('hashchange', onHashChange)
  await guard(initialize, '连接 Agent 失败')
  firstRun.value = !model.value
  await history.load()
  if (life.value?.historyId) await guard(() => history.openById(life.value.historyId), '读取来源对话失败')
  else await openFromHash(true)
  initialized = true
  // 每 1 秒重新读取对话列表：手机发来的新对话、别处新建的对话会自动出现
  historyTimer = setInterval(() => { void history.load() }, 1000)
  const id = urlId.value
  if (!settingsOpen.value && id && id !== idFromHash()) window.history.replaceState(null, '', `#/${encodeURIComponent(id)}`)
  if (firstRun.value && !settingsOpen.value) openSettings()
  void offerGrowthSetup()
})
onBeforeUnmount(() => {
  window.removeEventListener('keydown', onShortcut)
  window.removeEventListener('hashchange', onHashChange)
  clearInterval(historyTimer)
  dispose()
})

function onShortcut(event) {
  if (settingsOpen.value) {
    if (event.key === 'Escape') closeSettings()
    return
  }
  if (growthOpen.value || phoneDataOpen.value) return
  if (event.key === 'Escape' && !event.defaultPrevented && !searchOpen.value) closeDrawer()
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault()
    searchOpen.value = !searchOpen.value
  }
}

watch(running, (value, previous) => {
  // 任务结束后取回完整的频道消息（含私聊），刷新后也能回看
  if (previous && !value) {
    void history.load()
    const returned = takeReturnedText()
    if (returned) {
      chatPane.value?.append(returned)
      showToast(phoneRunning.value ? '手机任务正在执行，消息已退回输入框' : '会话已切换，请重新打开目标对话后发送')
    }
    // void loadChannel()
  }
})
watch(hasLive, (value) => {
  if (!value && !hasReplay.value) traceOpen.value = false
})
watch(traceShown, (value) => {
  if (!value) traceOpen.value = false
})

function focusSoon() {
  setTimeout(() => chatPane.value?.focus(), 0)
}

async function handleSend(text) {
  if (visibleLife.value) return run(text)
  const target = history.selected.value?.id
  if (target) {
    const resumed = await guard(() => resumeChat(target), '继续对话失败')
    if (!resumed || history.selected.value?.id !== target) return
    history.close()
    focusSoon()
  }
  await guard(() => run(text), '发送失败')
}

// 设置面板里桥接的开关或绑定状态变了：重新读取会话是否被占用
async function onRelayChanged() {
  await refreshPhoneRunning()
}

// 修改某条用户消息并重新生成；重试 = 用原文重新生成
function handleEdit(id, text) {
  const users = msgs.value.filter(m => m.kind === 'user')
  const index = users.findIndex(m => m.id === id)
  if (index >= 0) rewind(index, text)
}

function handleRetry(id) {
  const index = msgs.value.findIndex(m => m.id === id)
  const user = msgs.value.slice(0, index).reverse().find(m => m.kind === 'user')
  if (user) handleEdit(user.id, user.text)
}

async function startNew(path) {
  closeDrawer()
  history.close()
  if (!hasLive.value) {
    if (path && normalize(path) !== normalize(workspace.value)) {
      await guard(() => changeWorkspace(path), '切换工作区失败')
    }
    focusSoon()
    return
  }
  const ok = await guard(() => newChatIn(path), '新建对话失败')
  if (ok) {
    showToast('已新建对话，原对话已保留')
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
  chatPane.value?.attach({ kind: 'conversation', id: source.id, title: source.title || '未命名对话' })
}

async function draftGrowth(text) {
  growthOpen.value = false
  history.close()
  await nextTick()
  chatPane.value?.append(text)
}

async function openGrowthSource(id) {
  if (running.value) {
    showToast('任务结束后可查看来源')
    return
  }
  growthOpen.value = false
  await guard(() => history.openById(id), '读取来源对话失败')
}

async function openHistory(conversation) {
  if (newChatBusy.value) return
  if (running.value) {
    showToast('任务运行期间不能查看历史对话')
    return
  }
  closeDrawer()
  searchOpen.value = false
  await history.open(conversation)
}

function openLive() {
  if (newChatBusy.value) return
  closeDrawer()
  history.close()
}

async function handleWorkspace(path) {
  await guard(() => changeWorkspace(path), '切换工作区失败')
}

async function handleMode(next) {
  await guard(() => setMode(next), '切换权限失败')
}

async function handleTeamMode(enabled) {
  await guard(() => setTeamMode(enabled), '切换多 Agent 模式失败')
}

function onSettingsSaved(view) {
  model.value = view.model
  if (firstRun.value) nextTick(offerGrowthSetup)
  firstRun.value = false
  showToast('模型配置已保存并生效')
}

async function handleRename({ conversation, title: next }) {
  await guard(() => history.rename(conversation, next), '重命名失败')
}

async function handleHistoryAction(conversation, action) {
  if (running.value || newChatBusy.value || phoneRunning.value) return
  const label = { archive: '归档', restore: '恢复', remove: '删除' }[action]
  newChatBusy.value = true
  try {
    await history.manage(conversation, action)
    if (action !== 'restore') detachConversation(conversation.id)
    showToast('已' + label + '对话')
  } catch (error) {
    showToast(label + '失败：' + error.message)
  } finally {
    newChatBusy.value = false
  }
}
</script>

<template>
  <div
    v-show="!settingsOpen"
    v-page-motion="!settingsOpen"
    ref="panelRoot"
    class="app"
    :data-side="sideClosed ? 'closed' : 'open'"
    :data-trace="traceOpen && traceShown ? 'open' : 'closed'">
    <div v-if="drawer" class="drawer-shade" aria-hidden="true" @click="closeDrawer" />
    <aside class="side" :inert="sideClosed">
      <SideBar
        :groups="groups"
        :active-id="activeId"
        :running="running"
        :busy="newChatBusy || phoneRunning"
        :sort="history.sort.value"
        :loading="history.loading.value"
        :has-more="Boolean(history.nextBefore.value)"
        :error="history.error.value"
        :team-mode="teamMode"
        :team-available="teamAvailable"
        :mode-busy="modeBusy"
        @new-chat="startNew()"
        @new-in="startNew"
        @growth="openGrowth()"
        @phone-data="phoneDataOpen = true"
        @search="searchOpen = true"
        @collapse="sideClosed = true"
        @open="openHistory"
        @open-live="openLive"
        @rename="handleRename"
        @manage="handleHistoryAction"
        @sort="history.setSort"
        @theme="toggleTheme"
        @settings="openSettings()"
        @team-mode="handleTeamMode"
        @more="history.load({ append: true })"
        @retry="history.load()" />
    </aside>

    <ChatPane
      ref="chatPane"
      :inert="Boolean(drawer)"
      :view="view"
      :title="title"
      :msgs="shownMsgs"
      :conversation-id="conversationId"
      :side-closed="sideClosed"
      :trace-open="traceOpen"
      :trace-available="view === 'history' && hasReplay"
      :team="groupView"
      :agents="groupAgents"
      :channel="groupChannel"
      :lead-model="model"
      :history-loading="history.messagesLoading.value"
      :history-error="history.messagesError.value"
      :history-has-more="history.messagesHasMore.value"
      :weixin-history="history.selected.value?.source === 'weixin' && history.selected.value.status === 'active'"
      :queued="view === 'chat' ? queue : []"
      :composer="composerProps"
      :life="visibleLife"
      @open-life="offer => openLife(offer, historyId)"
      @close-life="closeLife"
      @send="handleSend"
      @stop="stop"
      @send-now="sendNow"
      @retry="handleRetry"
      @edit="handleEdit"
      @decide="decide"
      @answer="answerQuestion"
      @growth="openGrowth"
      @open-side="sideClosed = false"
      @toggle-trace="traceOpen = !traceOpen"
      @fork="forkFromHistory"
      @update:mode="handleMode"
      @update:effort="value => effort = value"
      @select-workspace="handleWorkspace"
      @history-more="history.loadMessages(true)"
      @history-retry="history.loadMessages(false)"
      @open-relay="openSettings('relay')" />

    <aside class="trace" :inert="!traceOpen || !traceShown">
      <TraceDrawer
        v-if="view === 'history'"
        :key="history.selected.value?.id"
        :steps="[]"
        :agents="replayAgentList"
        :channel="replayChannelList"
        status=""
        :tokens="0"
        readonly
        @close="traceOpen = false" />
      <TraceDrawer v-else :steps="steps" :agents="agents" :channel="channel" :lead-model="model" :status="status" :tokens="tokens" @close="traceOpen = false" />
    </aside>

    <PhoneDataDialog v-if="phoneDataOpen" @close="phoneDataOpen = false" @settings="phoneDataOpen = false; openSettings('relay')" />
    <GrowthDialog v-if="growthOpen" :section="growthSection" @close="growthOpen = false" @source="openGrowthSource" @draft="draftGrowth" />
    <SearchModal
      :open="searchOpen"
      :conversations="history.conversations.value"
      :has-more="Boolean(history.nextBefore.value)"
      :loading="history.loading.value"
      @close="searchOpen = false"
      @open="openHistory"
      @more="history.load({ append: true })" />
  </div>
  <SettingsPage
    v-if="settingsOpen"
    :tab="settingsTab"
    :running="running || phoneRunning"
    :first-run="firstRun"
    @navigate="openSettings"
    @close="closeSettings"
    @saved="onSettingsSaved"
    @notice="showToast"
    @relay-changed="onRelayChanged" />
  <ToastMessage :text="toastText" />
</template>
