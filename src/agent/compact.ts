import type { LlmMessage } from '../llm/types.js'

/** 触发压缩的用量比例。 */
export const COMPACT_THRESHOLD = 0.95
/** 压缩后保留最近消息的预算占窗口的比例。 */
export const KEEP_RECENT_RATIO = 0.25
/** 无真实用量时的粗略估算：每个 token 约对应的字符数（偏保守，兼顾中英文）。 */
export const CHARS_PER_TOKEN = 2.5

const TOOL_ARGS_CHARS = 300
const TOOL_RESULT_CHARS = 600
const TEXT_CHARS = 4000

export function estimateTokens(messages: LlmMessage[]): number {
  return Math.ceil(JSON.stringify(messages).length / CHARS_PER_TOKEN)
}

function isUserText(message: LlmMessage): boolean {
  return message.role === 'user' &&
    (typeof message.content === 'string' ||
      !message.content.some((block) => block.type === 'tool_result'))
}

/**
 * 选出压缩边界：返回保留部分的起始下标（一定是用户文本消息，避免拆开 tool_use/tool_result）。
 * 最近一条用户消息必留；在不超过 keepChars 的前提下尽量多留。返回 0 表示没有可压缩的内容。
 */
export function findCompactionSplit(messages: LlmMessage[], keepChars: number): number {
  const starts = messages.flatMap((message, index) => isUserText(message) ? [index] : [])
  const last = starts.at(-1)
  if (last === undefined) return 0

  let split = last
  let size = JSON.stringify(messages.slice(last)).length
  for (let i = starts.length - 2; i >= 0; i -= 1) {
    const start = starts[i] as number
    const next = starts[i + 1] as number
    size += JSON.stringify(messages.slice(start, next)).length
    if (size > keepChars) break
    split = start
  }
  return split
}

/** 把待压缩的消息渲染成可读文本，工具参数与结果截短。 */
export function renderTranscript(messages: LlmMessage[]): string {
  const lines: string[] = []
  for (const message of messages) {
    const label = message.role === 'user' ? '用户' : '助手'
    if (typeof message.content === 'string') {
      lines.push(`${label}：${clip(message.content, TEXT_CHARS)}`)
      continue
    }
    for (const block of message.content) {
      if (block.type === 'text') {
        lines.push(`${label}：${clip(block.text, TEXT_CHARS)}`)
      } else if (block.type === 'tool_use') {
        lines.push(`助手调用工具 ${block.name}：${clip(JSON.stringify(block.input), TOOL_ARGS_CHARS)}`)
      } else if (block.type === 'tool_result') {
        lines.push(`工具结果：${clip(block.content, TOOL_RESULT_CHARS)}`)
      }
    }
  }
  return lines.join('\n')
}

/** 转写文本过长时保留末尾（较新的内容），并注明前面被省略。 */
export function fitTranscript(transcript: string, maxChars: number): string {
  if (transcript.length <= maxChars) return transcript
  return `[更早的记录因过长已省略]\n${transcript.slice(transcript.length - maxChars)}`
}

/** 把摘要并入保留部分的第一条用户消息，避免出现连续的用户消息。 */
export function prependSummary(kept: LlmMessage[], summaryText: string): LlmMessage[] {
  const [first, ...rest] = kept
  if (!first) return [{ role: 'user', content: summaryText }]
  const merged: LlmMessage = typeof first.content === 'string'
    ? { role: first.role, content: `${summaryText}\n\n${first.content}` }
    : { role: first.role, content: [{ type: 'text', text: summaryText }, ...first.content] }
  return [merged, ...rest]
}

function clip(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max)}…[已截断]` : text
}

/** 工具结果末尾附带的预算提示只对当时有意义，交接时去掉，免得新模型被过期的轮数误导。 */
const BUDGET_NOTE = /\n?\[系统提示：本次任务已用 \d+\/\d+ 轮、\d+\/\d+ 次工具调用[^\]]*\]/g

function stripBudgetNote(content: string): string {
  return content.replace(BUDGET_NOTE, '')
}

const HANDOFF_ARGS_CHARS = 200
const HANDOFF_RESULT_CHARS = 4000

/**
 * 跨厂商接管的拆分：除任务说明（第一条消息）外的全部历史，以及最近几次工具调用的结果原文。
 * 最近的调用/结果对从历史里剔除，它们的结果改以纯文本附在新上下文中（不带工具块，跨协议安全）。
 */
export function splitForHandoff(
  messages: LlmMessage[],
  recentCalls = 3
): { middle: LlmMessage[]; recent: string } {
  const calls = new Map<string, string>()
  const results: Array<{ id: string; content: string }> = []

  for (const message of messages) {
    if (!Array.isArray(message.content)) continue
    for (const block of message.content) {
      if (block.type === 'tool_use') {
        calls.set(block.id, `${block.name}(${clip(JSON.stringify(block.input), HANDOFF_ARGS_CHARS)})`)
      } else if (block.type === 'tool_result') {
        results.push({ id: block.toolUseId, content: stripBudgetNote(block.content) })
      }
    }
  }

  const kept = results.slice(-recentCalls)
  const keptIds = new Set(kept.map((result) => result.id))
  const belongsToKept = (message: LlmMessage): boolean => {
    if (!Array.isArray(message.content)) return false
    const blocks = message.content
    const toolUses = blocks.filter((block) => block.type === 'tool_use')
    const toolResults = blocks.filter((block) => block.type === 'tool_result')
    if (toolUses.length > 0) return toolUses.every((block) => keptIds.has(block.id))
    if (toolResults.length > 0) return toolResults.every((block) => keptIds.has(block.toolUseId))
    return false
  }

  const middle = messages.slice(1).filter((message) => !belongsToKept(message))
  const recent = kept
    .map((result) => `- ${calls.get(result.id) ?? result.id}\n结果：${clip(result.content, HANDOFF_RESULT_CHARS)}`)
    .join('\n\n')
  return { middle, recent }
}
