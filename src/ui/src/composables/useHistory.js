import { computed, ref } from 'vue'
import { deleteHistory, getHistory, getHistoryMessages, getHistoryTeam, renameHistory } from '../api'

const SORT_KEY = 'humanize-history-sort'

function readSort() {
  try {
    return localStorage.getItem(SORT_KEY) === 'name' ? 'name' : 'recent'
  } catch {
    return 'recent'
  }
}

export function baseName(path) {
  if (!path) return '未记录工作区'
  const parts = path.split(/[\\/]+/).filter(Boolean)
  return parts.at(-1) || path
}

export function formatDay(timestamp, now = new Date()) {
  const date = new Date(timestamp)
  const startOfDay = (value) => new Date(value.getFullYear(), value.getMonth(), value.getDate()).getTime()
  const days = Math.round((startOfDay(now) - startOfDay(date)) / 86400000)
  if (days <= 0) return '今天'
  if (days === 1) return '昨天'
  if (days < 7) return '周' + '日一二三四五六'[date.getDay()]
  return `${date.getMonth() + 1}/${date.getDate()}`
}

export function useHistory() {
  const conversations = ref([])
  const nextBefore = ref(null)
  const loading = ref(false)
  const error = ref('')
  const sort = ref(readSort())
  const selected = ref(null)
  const messages = ref([])
  const messagesOffset = ref(0)
  const messagesHasMore = ref(false)
  const messagesLoading = ref(false)
  const messagesError = ref('')
  // 这个会话里的团队运行回放（成员、轨迹、评价、频道消息）；没有团队运行时为空
  const team = ref([])
  let listRequest = 0
  let messageRequest = 0

  async function load({ append = false } = {}) {
    if (loading.value) return
    const id = ++listRequest
    loading.value = true
    error.value = ''
    try {
      const data = await getHistory(append ? nextBefore.value : null)
      if (id !== listRequest) return
      conversations.value = append ? [...conversations.value, ...data.conversations] : data.conversations
      nextBefore.value = data.next_before
    } catch (err) {
      if (id === listRequest) error.value = err.message
    } finally {
      if (id === listRequest) loading.value = false
    }
  }

  function setSort(value) {
    sort.value = value
    try {
      localStorage.setItem(SORT_KEY, value)
    } catch {
      // 存储不可用时仅保留当前页面内的选择
    }
  }

  async function open(conversation) {
    selected.value = conversation
    messages.value = []
    messagesOffset.value = 0
    messagesHasMore.value = false
    messagesError.value = ''
    team.value = []
    // void loadTeam(conversation.id)
    await loadMessages(false)
  }

  // 团队回放只是附加信息：取不到不影响看对话
  async function loadTeam(id) {
    try {
      const data = await getHistoryTeam(id)
      if (selected.value?.id === id) team.value = data.runs ?? []
    } catch {
      if (selected.value?.id === id) team.value = []
    }
  }

  // 按 id 打开：先查已加载的列表，没有再向服务端取（刷新后列表只有第一页）
  async function openById(id) {
    const known = conversations.value.find((item) => item.id === id)
    if (known) return open(known)
    const data = await getHistoryMessages(id, 0)
    return open(data.conversation)
  }

  function close() {
    messageRequest += 1
    selected.value = null
    messages.value = []
    team.value = []
    messagesLoading.value = false
  }

  async function loadMessages(append) {
    const conversation = selected.value
    if (!conversation || messagesLoading.value) return
    const id = ++messageRequest
    const offset = append ? messagesOffset.value : 0
    messagesLoading.value = true
    messagesError.value = ''
    try {
      const data = await getHistoryMessages(conversation.id, offset)
      if (id !== messageRequest || selected.value?.id !== conversation.id) return
      const page = toViewMessages(conversation.id, offset, data.messages)
      messages.value = append ? [...messages.value, ...page] : page
      messagesOffset.value = offset + data.messages.length
      messagesHasMore.value = data.has_more
    } catch (err) {
      if (id === messageRequest) messagesError.value = err.message
    } finally {
      if (id === messageRequest) messagesLoading.value = false
    }
  }

  async function rename(conversation, title) {
    await renameHistory(conversation.id, title)
    conversation.title = title
    if (selected.value?.id === conversation.id) selected.value = { ...selected.value, title }
  }

  async function remove(conversation) {
    await deleteHistory(conversation.id)
    conversations.value = conversations.value.filter((item) => item.id !== conversation.id)
    if (selected.value?.id === conversation.id) close()
  }

  const sortedConversations = computed(() => {
    const list = [...conversations.value]
    if (sort.value === 'name') {
      list.sort((a, b) => (a.title || '').localeCompare(b.title || '', 'zh'))
    }
    return list
  })

  return {
    conversations, sortedConversations, nextBefore, loading, error, sort, selected,
    messages, team, messagesHasMore, messagesLoading, messagesError,
    load, setSort, open, openById, close, loadMessages, rename, remove
  }
}

export function toViewMessages(conversationId, offset, messages) {
  return messages.map((message, index) => ({
    id: `${conversationId}-${offset + index}`,
    kind: message.role === 'user' ? 'user' : message.role === 'assistant' ? 'agent' : 'chip',
    text: message.role === 'tool' ? truncate(message.text, 80) : message.text,
    at: message.created_at
  }))
}

function truncate(text, max) {
  const value = String(text ?? '').replace(/\s+/g, ' ').trim()
  return value.length > max ? value.slice(0, max) + '…' : value
}
