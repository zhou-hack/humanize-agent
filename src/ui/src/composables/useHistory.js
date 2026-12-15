import { computed, ref } from 'vue'
import { deleteHistory, getHistory, getHistoryMessages, getHistoryTeam, renameHistory, setHistoryArchived } from '../api'

const LIST_FAILURE_LIMIT = 5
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
  let consecutiveFailures = 0
  let listRequest = 0
  let messageRequest = 0
  const calls = new Map()

  async function load({ append = false } = {}) {
    if (loading.value) return
    const id = ++listRequest
    loading.value = true
    try {
      const data = await getHistory(append ? nextBefore.value : null)
      if (id !== listRequest) return
      // 轮询只更新首页，保留已展开的后续页，避免旧归档每秒消失。
      const keepTail = !append && data.has_more && conversations.value.length > data.conversations.length
      const merged = append ? [...conversations.value, ...data.conversations]
        : keepTail ? [...data.conversations, ...conversations.value] : data.conversations
      const seen = new Set()
      conversations.value = merged.filter(item => {
        if (seen.has(item.id)) return false
        seen.add(item.id)
        return true
      })
      if (!keepTail) nextBefore.value = data.next_before
      const current = selected.value
      if (!append && current?.source === 'weixin' && current.status === 'active') {
        const latest = data.conversations.find(item => item.id === current.id)
        if (messagesHasMore.value || latest?.last_message_at > current.last_message_at) {
          await loadMessages(true, true)
        }
      }
      consecutiveFailures = 0
      error.value = ''
    } catch {
      if (id !== listRequest) return
      consecutiveFailures++
      if (consecutiveFailures >= LIST_FAILURE_LIMIT) error.value = '连接失败，请检查服务是否仍在运行'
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
    messagesLoading.value = false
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
    if (data.conversation.source === 'growth') return 'growth'
    return open(data.conversation)
  }

  function close() {
    calls.clear()
    messageRequest += 1
    selected.value = null
    messages.value = []
    team.value = []
    messagesLoading.value = false
  }

  async function loadMessages(append, background = false) {
    const conversation = selected.value
    if (!conversation || messagesLoading.value) return
    const id = ++messageRequest
    let offset = append ? messagesOffset.value : 0
    if (!background) {
      messagesLoading.value = true
      messagesError.value = ''
    }
    try {
      // 微信对话跟到最新一页。偏移量按原始消息计算，避免隐藏的工具调用导致重复。
      do {
        const data = await getHistoryMessages(conversation.id, offset)
        if (id !== messageRequest || selected.value?.id !== conversation.id) return
        if (!offset) calls.clear()
        const page = toViewMessages(conversation.id, offset, data.messages, calls)
        messages.value = offset ? [...messages.value, ...page] : page
        offset += data.messages.length
        messagesOffset.value = offset
        messagesHasMore.value = data.has_more
        messagesError.value = ''
        selected.value = data.conversation
        if (!data.messages.length || data.conversation.source !== 'weixin' || data.conversation.status !== 'active') break
      } while (messagesHasMore.value)
    } catch (err) {
      // 后台补读失败保留原消息和草稿，下次轮询仍从已读位置重试。
      if (!background && id === messageRequest) messagesError.value = err.message
    } finally {
      if (id === messageRequest) messagesLoading.value = false
    }
  }

  async function rename(conversation, title) {
    await renameHistory(conversation.id, title)
    conversation.title = title
    if (selected.value?.id === conversation.id) selected.value = { ...selected.value, title }
  }

  async function manage(conversation, action) {
    const id = conversation.id
    if (action === 'remove') {
      await deleteHistory(id)
      conversations.value = conversations.value.filter(item => item.id !== id)
    } else {
      const archived = action === 'archive'
      await setHistoryArchived(id, archived)
      const status = archived ? 'closed' : 'active'
      const item = conversations.value.find(item => item.id === id)
      if (item) item.status = status
      if (selected.value?.id === id) selected.value.status = status
    }
    if (selected.value?.id === id && action !== 'restore') close()
    await load()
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
    load, setSort, open, openById, close, loadMessages, rename, manage
  }
}

export function formatOutput(value) {
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2)
}

export function toViewMessages(conversationId, offset, messages, calls = new Map()) {
  const out = []
  messages.forEach((message, index) => {
    const id = `${conversationId}-${offset + index}`
    const at = message.created_at
    if (message.role !== 'tool') {
      calls.clear()
      for (const call of message.calls ?? []) calls.set(call.id, call)
      if (message.role === 'assistant' && !message.text?.trim()) return
      out.push({ id, at, kind: message.role === 'user' ? 'user' : 'agent', text: message.text,
        ...(message.life ? { life: message.life } : {}) })
      return
    }
    // 调用和结果可能分属两页。旧版记录仅有摘要时不推断执行是否成功。
    const tool = message.tool
    const call = calls.get(tool?.id)
    calls.delete(tool?.id)
    const name = tool?.name || call?.name || message.text?.match(/^\[工具 ([^\]]+)\]/)?.[1] || '工具调用'
    const result = tool?.result
    const status = result?.ok === true ? 'ok' : result?.ok === false ? 'err' : 'saved'
    const output = status === 'saved' ? message.text : formatOutput(result.ok ? result.data : result.error)
    out.push({ id, at, kind: 'chip', tool: name, text: '调用 ' + name,
      step: { id: tool?.id ?? id, name, args: call?.input, status, output,
        ...(name === 'offer_life_save' && result?.ok ? { life: result.data } : {}) } })
  })
  return out
}
