import { Ajv } from 'ajv'
import type { LlmClient } from '../llm/types.js'
import { assertSafeMemoryText } from '../memory/core.js'
import { renderPrompt } from '../prompt/loader.js'
import { ToolError } from '../tools/tool_calling/errors.js'

export const kinds = ['study', 'project', 'competition', 'internship', 'interest', 'goal', 'other'] as const

export interface GrowthEvent {
  kind: typeof kinds[number]
  date: string
  content: string
  evidence: string
  confidence: number
  skills?: { name: string; level: string }[]
  goal?: { name: string; status: 'active' | 'completed' | 'paused' }
}

const shortText = { type: 'string', pattern: '\\S', maxLength: 120 }
const validate = new Ajv().compile<GrowthEvent[]>({
  type: 'array', maxItems: 12, uniqueItems: true,
  items: {
    type: 'object', additionalProperties: false,
    required: ['kind', 'date', 'content', 'evidence', 'confidence'],
    properties: {
      kind: { enum: kinds },
      date: { type: 'string' },
      content: { ...shortText, maxLength: 300 },
      evidence: { ...shortText, maxLength: 300 },
      confidence: { type: 'number', minimum: 0, maximum: 1 },
      skills: {
        type: 'array', maxItems: 12,
        items: {
          type: 'object', additionalProperties: false, required: ['name', 'level'],
          properties: { name: shortText, level: shortText }
        }
      },
      goal: {
        type: 'object', additionalProperties: false, required: ['name', 'status'],
        properties: { name: shortText, status: { enum: ['active', 'completed', 'paused'] } }
      }
    }
  }
})

export function correctedEvent(input: unknown, evidence: string): GrowthEvent {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ToolError('invalid_args', '请提供更正后的记录')
  }
  const rows: unknown = [{ ...input, evidence, confidence: 1 }]
  if (!validate(rows) || !rows[0] || (rows[0].kind === 'goal' && !rows[0].goal)) {
    throw new ToolError('invalid_args', '请检查类别、内容、技能和目标字段')
  }
  const event = rows[0]
  checkDate(event.date)
  const names = event.skills?.map(s => s.name.trim().toLowerCase()) ?? []
  if (new Set(names).size !== names.length) throw new ToolError('invalid_args', '技能名称不能重复')
  assertSafeMemoryText(JSON.stringify(event))
  return event
}

export function checkDate(date: string): string {
  const time = Date.parse(date)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(time)
      || new Date(time).toISOString().slice(0, 10) !== date) {
    throw new ToolError('invalid_args', '日期必须为有效的 YYYY-MM-DD')
  }
  return date
}

export interface LifeQuestion {
  evidence: string
  question: string
}

export function canArchive(text: string): boolean {
  if (!text.trim() || /(?:别|不要|不准|不用|禁止)(?:再|帮我|自动)?(?:记录|记住|记下|记|保存|存档|留档)/.test(text)) return false
  try {
    assertSafeMemoryText(text)
    return true
  } catch {
    return false
  }
}

export async function extract(llm: LlmClient, text: string, createdAt: number, material = false,
  onQuestion?: (value: LifeQuestion) => void): Promise<GrowthEvent[]> {
  try {
    assertSafeMemoryText(text)
  } catch (error) {
    if (!material && error instanceof ToolError && error.code === 'sensitive') return []
    throw error
  }
  const local = new Date(createdAt)
  const today = new Date(createdAt - local.getTimezoneOffset() * 60000).toISOString().slice(0, 10)
  const response = await llm.complete({
    system: renderPrompt('task/growth') + (material ? '\n' + renderPrompt('task/growth-material')
      : onQuestion ? '\n' + renderPrompt('task/life-question') : ''),
    messages: [{ role: 'user', content: JSON.stringify({ today, text }) }],
    signal: AbortSignal.timeout(120000)
  })
  const raw = response.content.flatMap(b => b.type === 'text' ? [b.text] : []).join('').trim()
  const parsed = JSON.parse(raw.replace(/^\x60{3}(?:json)?\s*|\s*\x60{3}$/gi, ''))
  const wrapped = onQuestion && parsed && !Array.isArray(parsed)
  const events: unknown = wrapped ? parsed.events : parsed
  if (wrapped && parsed.life && canArchive(text)) {
    const { question, evidence } = parsed.life
    if (typeof question === 'string' && question.trim() && question.length <= 150 && canArchive(question)
        && typeof evidence === 'string' && evidence.trim() && evidence.length <= 300 && text.includes(evidence)) {
      onQuestion?.({ evidence, question: question.trim() })
    }
  }
  if (!validate(events)) throw new Error('成长记录格式错误')
  assertSafeMemoryText(JSON.stringify(events))
  for (const event of events) {
    if (checkDate(event.date) > today || !text.includes(event.evidence) || (event.kind === 'goal' && !event.goal)) {
      throw new Error('成长记录缺少有效日期、原文或目标')
    }
  }
  return events
}
