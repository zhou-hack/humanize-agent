<script setup>
import { onMounted, ref } from 'vue'
import IntroOverlay from './components/IntroOverlay.vue'
import RailNav from './components/RailNav.vue'
import ChatPane from './components/ChatPane.vue'
import CampusAdvicePane from './components/CampusAdvicePane.vue'
import RunBench from './components/RunBench.vue'
import ToastMessage from './components/ToastMessage.vue'
import WorkspaceDialog from './components/WorkspaceDialog.vue'
import HistoryDialog from './components/HistoryDialog.vue'
import ConnectionSettingsDialog from './components/ConnectionSettingsDialog.vue'
import { useAgentRun } from './composables/useAgentRun'
import { useTheme } from './composables/useTheme'
import { useToast } from './composables/useToast'
import { CET_COACH_PROMPT, EVENT_CURATION_PROMPT } from './skillPrompts'

const collapsed = ref(true)
const introReveal = ref(false)
const activeView = ref('chat')
const activeNav = ref('chat')
const conversationView = ref('chat')
const workspaceDialogOpen = ref(false)
const historyDialogOpen = ref(false)
const connectionDialogOpen = ref(false)
const {
  msgs, steps, tokens, status, running, newChatBusy, effort, model, mode, modeBusy, workspace,
  initialize, setMode, run, stop, decide, changeWorkspace, newChat
} = useAgentRun()
const { toggleTheme } = useTheme()
const { text: toastText, show: showToast } = useToast()
let chatMessages = []
let curationMessages = []
let curationStarted = false
let cetMessages = []
let cetStarted = false

onMounted(async () => {
  try {
    await initialize()
  } catch (error) {
    showToast(`连接 Agent 失败：${error.message}`)
  }
})

async function handleMode(next) {
  try {
    await setMode(next)
  } catch (error) {
    showToast(error.message)
  }
}

function openCurrentChat() {
  activeView.value = conversationView.value
  activeNav.value = conversationView.value
}

async function handleNewChat() {
  curationMessages = []
  cetMessages = []
  curationStarted = false
  cetStarted = false
  msgs.value = chatMessages
  conversationView.value = 'chat'
  activeNav.value = 'new-chat'
  activeView.value = 'chat'
  try {
    const created = await newChat()
    chatMessages = msgs.value
    if (created) showToast('记忆已保存，当前对话已归档')
  } catch (error) {
    showToast(`新建对话失败，当前对话未归档：${error.message}`)
  }
}

function startEventCuration() {
  if (conversationView.value !== 'event-curation') {
    if (conversationView.value === 'cet-coach') cetMessages = msgs.value
    else chatMessages = msgs.value
    msgs.value = curationMessages
  }
  conversationView.value = 'event-curation'
  activeNav.value = 'event-curation'
  activeView.value = 'event-curation'
}

function startCetCoach() {
  if (conversationView.value !== 'cet-coach') {
    if (conversationView.value === 'event-curation') curationMessages = msgs.value
    else chatMessages = msgs.value
    msgs.value = cetMessages
  }
  conversationView.value = 'cet-coach'
  activeNav.value = 'cet-coach'
  activeView.value = 'cet-coach'
}

function openCampusAdvice() {
  activeNav.value = 'campus-advice'
  activeView.value = 'campus-advice'
}

function closeCampusAdvice() {
  activeView.value = conversationView.value
  activeNav.value = conversationView.value
}

async function handleSend(text) {
  const view = conversationView.value
  let prompt = text
  if (view === 'event-curation' && !curationStarted) prompt = EVENT_CURATION_PROMPT + text
  else if (view === 'cet-coach' && !cetStarted) prompt = CET_COACH_PROMPT + text
  if (!await run(prompt, { displayText: text })) return
  if (view === 'event-curation') curationStarted = true
  else if (view === 'cet-coach') cetStarted = true
}

function openHistory() {
  activeNav.value = 'history'
  historyDialogOpen.value = true
}

function openConnectionSettings() {
  activeNav.value = 'connection-settings'
  connectionDialogOpen.value = true
}

function handleToggleTheme(event) {
  activeNav.value = 'toggle-theme'
  toggleTheme(event)
}

async function handleWorkspace(path) {
  try {
    await changeWorkspace(path)
    workspaceDialogOpen.value = false
    showToast('工作区已切换')
  } catch (error) {
    showToast(`切换工作区失败：${error.message}`)
  }
}

async function handleConnectionSaved() {
  try {
    await initialize()
    showToast('连接设置已保存并生效')
  } catch (error) {
    showToast(`连接已保存，但状态刷新失败：${error.message}`)
  }
}

async function handleStop() {
  try {
    await stop()
  } catch (error) {
    showToast(`中止失败：${error.message}`)
  }
}
</script>

<template>
  <div class="app" :class="{ collapsed, 'intro-reveal': introReveal }">
    <IntroOverlay @complete="played => introReveal = played" />
    <RailNav
      :running="running"
      :new-chat-busy="newChatBusy"
      :active-nav="activeNav"
      @current-chat="openCurrentChat"
      @new-chat="handleNewChat"
      @history="openHistory"
      @event-curation="startEventCuration"
      @cet-coach="startCetCoach"
      @campus-advice="openCampusAdvice"
      @connection-settings="openConnectionSettings"
      @toggle-theme="handleToggleTheme" />

    <ChatPane
      v-show="activeView !== 'campus-advice'"
      :msgs="msgs"
      :event-curation="conversationView === 'event-curation'"
      :cet-coach="conversationView === 'cet-coach'"
      :running="running"
      :new-chat-busy="newChatBusy"
      :collapsed="collapsed"
      :effort="effort"
      :model-name="model"
      :mode="mode"
      :mode-busy="modeBusy"
      :workspace="workspace"
      @update:mode="handleMode"
      @update:effort="value => effort = value"
      @send="handleSend"
      @stop="handleStop"
      @decide="decide"
      @toggle-bench="collapsed = !collapsed"
      @change-workspace="workspaceDialogOpen = true" />
    <CampusAdvicePane v-if="activeView === 'campus-advice'" @close="closeCampusAdvice" />

    <RunBench :steps="steps" :status="status" :tokens="tokens" :msgs="msgs" />
    <WorkspaceDialog
      :open="workspaceDialogOpen"
      :current="workspace"
      @close="workspaceDialogOpen = false"
      @select="handleWorkspace" />
    <HistoryDialog :open="historyDialogOpen" @close="historyDialogOpen = false" />
    <ConnectionSettingsDialog
      :open="connectionDialogOpen"
      :running="running"
      @close="connectionDialogOpen = false"
      @saved="handleConnectionSaved" />
    <ToastMessage :text="toastText" />
  </div>
</template>
