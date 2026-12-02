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
