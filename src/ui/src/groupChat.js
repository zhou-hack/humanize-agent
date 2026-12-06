// 多 Agent 模式的群聊时间线：把主管的对话、频道里的成员发言和系统事件按时间合并成一串可渲染的条目。

const pad = (value) => String(value).padStart(2, '0')

/** 气泡头部的时间：今天只显示 HH:mm，更早的加上 MM-DD。 */
export function formatGroupTime(timestamp, now = new Date()) {
  if (!Number.isFinite(timestamp)) return ''
  const date = new Date(timestamp)
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  return sameDay(date, now) ? clock : `${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`
}

function sameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

/** 日期分隔线：今天、昨天、MM-DD，跨年显示完整日期。 */
export function formatDayLabel(timestamp, now = new Date()) {
  const date = new Date(timestamp)
  if (sameDay(date, now)) return '今天'
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
  if (sameDay(date, yesterday)) return '昨天'
  const md = `${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
  return date.getFullYear() === now.getFullYear() ? md : `${date.getFullYear()}-${md}`
}

const ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (char) => ESCAPES[char])

const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/**
 * 纯文本转安全的 HTML：转义后把 @提及 包成高亮标签，保留换行由样式的 white-space 负责。
 * names 是已知的参与者名（角色名可能带空格，最长的优先匹配）；其余 @ 开头的词按空白和标点截断。
 */
export function mentionHtml(text, names = []) {
  const known = [...names].filter(Boolean).sort((a, b) => b.length - a.length).map((name) => escapeRegExp(escapeHtml(name)))
  const pattern = new RegExp(`@(?:${[...known, '[^\\s@，,：:。.！!？?、]+'].join('|')})`, 'g')
  return escapeHtml(text).replace(pattern, (match) => `<span class="gc-at">${match}</span>`)
}

const SYSTEM_DROPPED = new Set(['spawn', 'report', 'channel', 'intervene', 'review'])
const LONG_TEXT = 280

/**
 * 构造时间线条目。
 * - msgs：useAgentRun 的主对话消息（用户、主管回复、工具调用、审批、系统提示），带 at 时间戳
 * - channel：频道消息（成员发言、主管派活、用户插话、介入与评价记录）
 * - agents：成员，用来取角色名与模型
 * 派活、交付、介入、评价在频道里都有记录，主对话里对应的系统提示在群聊里不再重复。
 */
export function buildTimeline({ msgs, channel, agents, leadModel, now = new Date() }) {
  const agentOf = (id) => agents.find((agent) => agent.id === id)
  const roleOf = (id) => {
    if (id === 'user') return '你'
    if (id === 'lead') return '主管'
    return agentOf(id)?.role ?? id
  }
  const whoOf = (id) => ({
    id,
    name: roleOf(id),
    model: id === 'lead' ? leadModel : agentOf(id)?.model ?? '',
    ai: id !== 'user'
  })
  const recipients = (to) => (to === 'all' ? '所有人' : to.map(roleOf).join('、'))
  const mentionNames = ['所有人', '主管', '你', ...agents.map((agent) => agent.role)]

  const fromMsgs = []
  let lastAt = 0
  let chipRun = null
  for (const msg of msgs) {
    const at = Number.isFinite(msg.at) ? msg.at : lastAt
    lastAt = at
    if (msg.kind === 'chip') {
      if (!chipRun) {
        chipRun = { key: `act-${msg.id}`, type: 'activity', at, chips: [] }
        fromMsgs.push(chipRun)
      }
      chipRun.chips.push(msg)
      continue
    }
    // 思考块夹在连续的工具调用之间时不打断它们
    if (msg.kind === 'thinking') continue
    chipRun = null
    if (msg.kind === 'user') {
      fromMsgs.push({ key: msg.id, type: 'bubble', side: 'right', at, who: whoOf('user'), format: 'user', text: msg.text, tags: [] })
    } else if (msg.kind === 'agent') {
      // 模型在工具调用前常吐出只有换行的文本：不显示空气泡
      if (!msg.text.trim()) continue
      fromMsgs.push({
        key: msg.id, type: 'bubble', side: 'left', at, who: whoOf('lead'), format: 'markdown',
        text: msg.text, streaming: Boolean(msg.streaming), tags: []
      })
    } else if (msg.kind === 'approval' || msg.kind === 'question') {
      fromMsgs.push({ key: msg.id, type: 'card', at, msg, who: whoOf(msg.agentId && msg.agentId !== 'lead' ? msg.agentId : 'lead') })
    } else if (msg.kind === 'system') {
      if (SYSTEM_DROPPED.has(msg.sys)) continue
      fromMsgs.push({
        key: msg.id, type: 'event', at, tone: msg.sys === 'stall' ? 'warn' : 'note', text: msg.text, detail: msg.detail ?? ''
      })
    }
  }

  const fromChannel = [...channel].sort((a, b) => a.createdAt - b.createdAt).map((message) => {
    const at = message.createdAt
    const tags = []
    if (message.private) tags.push({ text: '私聊', tone: 'lock' })
    if (message.tainted) tags.push({ text: '不可信', tone: 'warn' })
    if (message.kind === 'system') {
      const target = message.to === 'all' ? '' : `${recipients(message.to)}：`
      const tone = message.content.startsWith('[介入') ? 'lead' : 'note'
      return { key: message.id, type: 'event', at, tone, text: `${target}${message.content}`, detail: '' }
    }
    const mine = message.from === 'user'
    // 用户自己写的 @ 已经在内容里；主管和成员发言补上点名对象
    const prefix = mine ? '' : `@${recipients(message.to)} `
    if (message.kind === 'task') tags.push({ text: '派活', tone: 'plain' })
    if (message.kind === 'report') tags.push({ text: '交付', tone: 'ok' })
    if (message.kind === 'ask') tags.push({ text: '求助', tone: 'warn' })
    const text = `${prefix}${message.content}`
    return {
      key: message.id,
      type: 'bubble',
      side: mine ? 'right' : 'left',
      at,
      who: whoOf(message.from),
      format: 'text',
      text,
      mentions: mentionNames,
      long: text.length > LONG_TEXT,
      tags
    }
  })

  // 两串都已按时间排好：稳定归并，同一时刻主对话在前
  const merged = []
  let i = 0
  let j = 0
  while (i < fromMsgs.length || j < fromChannel.length) {
    const a = fromMsgs[i]
    const b = fromChannel[j]
    if (a && (!b || a.at <= b.at)) {
      merged.push(a)
      i += 1
    } else if (b) {
      merged.push(b)
      j += 1
    }
  }

  const out = []
  let lastDay = ''
  for (const item of merged) {
    if (item.at) {
      const label = formatDayLabel(item.at, now)
      const day = new Date(item.at).toDateString()
      if (day !== lastDay) {
        out.push({ key: `day-${day}`, type: 'day', text: label })
        lastDay = day
      }
    }
    out.push(item.type === 'bubble' ? { ...item, timeText: formatGroupTime(item.at, now) } : item)
  }
  return out
}

/** 正在干活的成员：状态为运行中、等待主管回复或暂停。 */
export function workingMembers(agents) {
  return agents.filter((agent) => ['running', 'waiting', 'paused'].includes(agent.status))
}
