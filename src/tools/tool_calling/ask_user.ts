import { ToolError } from './errors.js'
import type { ToolContext, ToolDefinition } from './types.js'

export type AskUserQuestionType = 'single' | 'multiple' | 'boolean' | 'text'

export interface AskUserOption {
  label: string
  description?: string
}

export interface AskUserQuestion {
  id: string
  type: AskUserQuestionType
  question: string
  options?: AskUserOption[]
  allow_other?: boolean
  placeholder?: string
  required?: boolean
}

export type AskUserValue = string | string[] | boolean | null

export interface AskUserAnswer {
  id: string
  value: AskUserValue
}

export interface AskUserRequest {
  title?: string
  questions: AskUserQuestion[]
}

export type AskUserResponse =
  | { status: 'answered'; answers: AskUserAnswer[] }
  | { status: 'dismissed' }

export type AskUserHandler = (
  request: AskUserRequest,
  context: ToolContext
) => Promise<AskUserResponse> | AskUserResponse

export interface AskUserToolsOptions {
  requestAnswer: AskUserHandler
  /** 等待用户回答的上限，默认 10 分钟。 */
  answerTimeoutMs?: number
}

const DEFAULT_ANSWER_TIMEOUT_MS = 10 * 60_000
const EXECUTOR_GRACE_MS = 5000
const MAX_QUESTIONS = 5
const MAX_OPTIONS = 8
const MAX_TEXT_CHARS = 2000

export function createAskUserTools(options: AskUserToolsOptions): ToolDefinition[] {
  const answerTimeoutMs = options.answerTimeoutMs ?? DEFAULT_ANSWER_TIMEOUT_MS
  if (!Number.isFinite(answerTimeoutMs) || answerTimeoutMs <= 0) {
    throw new TypeError('answerTimeoutMs 必须是正数')
  }

  return [{
    name: 'ask_user',
    description: [
      '向用户提问并等待回答。仅在需求存在会实质影响实现方案的歧义、缺少无法自行推断的关键信息、或需要用户在多个可行方案间取舍时使用；能从上下文、代码或记忆中确定的信息不要问。',
      `一次调用最多 ${MAX_QUESTIONS} 个问题，相关问题合并在同一次调用中，不要并行多次调用。`,
      '问题类型：single 单选（需提供 2-8 个 options）；multiple 多选（需提供 2-8 个 options）；boolean 是非题；text 自由输入。',
      '单选和多选可设置 allow_other 允许用户填写选项以外的答案。推荐选项放在 options 第一位并在 label 末尾标注“（推荐）”。',
      '返回 status=answered 时 answers 按问题 id 给出：single/text 为字符串，multiple 为字符串数组，boolean 为布尔值，可选问题未回答时为 null；status=dismissed 表示用户跳过了提问，应基于合理假设继续并说明假设。'
    ].join('\n'),
    parameters: {
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 100 },
        questions: {
          type: 'array',
          minItems: 1,
          maxItems: MAX_QUESTIONS,
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', pattern: '^[A-Za-z][A-Za-z0-9_-]{0,39}$' },
              type: { type: 'string', enum: ['single', 'multiple', 'boolean', 'text'] },
              question: { type: 'string', minLength: 1, maxLength: 500 },
              options: {
                type: 'array',
                minItems: 2,
                maxItems: MAX_OPTIONS,
                items: {
                  type: 'object',
                  properties: {
                    label: { type: 'string', minLength: 1, maxLength: 100 },
                    description: { type: 'string', maxLength: 300 }
                  },
                  required: ['label'],
                  additionalProperties: false
                }
              },
              allow_other: { type: 'boolean' },
              placeholder: { type: 'string', maxLength: 200 },
              required: { type: 'boolean' }
            },
            required: ['id', 'type', 'question'],
            additionalProperties: false
          }
        }
      },
      required: ['questions'],
      additionalProperties: false
    },
    effect: 'read',
    timeoutMs: answerTimeoutMs + EXECUTOR_GRACE_MS,
    handler: async (args, context) => {
      const request = args as AskUserRequest
      validateQuestions(request.questions)

      const response = await waitForAnswer(options.requestAnswer, request, context, answerTimeoutMs)
      if (response.status === 'dismissed') {
        return { status: 'dismissed', note: '用户跳过了提问，请基于合理假设继续并说明假设，或在无法继续时说明原因。' }
      }
      const answers = normalizeAnswers(request.questions, response.answers)
      return {
        status: 'answered',
        answers: answers.map((answer) => ({ id: answer.id, value: answer.value }))
      }
    }
  }]
}

export function validateQuestions(questions: AskUserQuestion[]): void {
  const ids = new Set<string>()
  for (const question of questions) {
    if (ids.has(question.id)) {
      throw new ToolError('invalid_args', `问题 id 重复: ${question.id}`)
    }
    ids.add(question.id)

    if (question.type === 'single' || question.type === 'multiple') {
      const labels = (question.options ?? []).map((option) => option.label)
      if (labels.length < 2) {
        throw new ToolError('invalid_args', `问题 ${question.id} 需要至少 2 个选项`)
      }
      if (new Set(labels).size !== labels.length) {
        throw new ToolError('invalid_args', `问题 ${question.id} 的选项不能重复`)
      }
    } else if (question.options !== undefined || question.allow_other !== undefined) {
      throw new ToolError('invalid_args', `问题 ${question.id} 的类型不支持 options 或 allow_other`)
    }
  }
}

/** 校验并规整用户答案；UI 层与工具层共用，保证两端判定一致。 */
export function normalizeAnswers(
  questions: AskUserQuestion[],
  rawAnswers: unknown
): AskUserAnswer[] {
  if (!Array.isArray(rawAnswers)) {
    throw new ToolError('invalid_args', '答案必须是数组')
  }
  const byId = new Map<string, unknown>()
  for (const raw of rawAnswers) {
    if (typeof raw !== 'object' || raw === null || typeof (raw as { id?: unknown }).id !== 'string') {
      throw new ToolError('invalid_args', '答案格式无效')
    }
    const { id, value } = raw as { id: string; value?: unknown }
    if (byId.has(id)) throw new ToolError('invalid_args', `答案 id 重复: ${id}`)
    byId.set(id, value)
  }
  for (const id of byId.keys()) {
    if (!questions.some((question) => question.id === id)) {
      throw new ToolError('invalid_args', `未知问题 id: ${id}`)
    }
  }

  return questions.map((question): AskUserAnswer => ({
    id: question.id,
    value: normalizeValue(question, byId.get(question.id))
  }))
}

function normalizeValue(question: AskUserQuestion, raw: unknown): AskUserValue {
  const required = question.required !== false
  const missing = (): AskUserValue => {
    if (required) throw new ToolError('invalid_args', `请回答问题: ${question.question}`)
    return null
  }

  if (question.type === 'boolean') {
    if (raw === undefined || raw === null) return missing()
    if (typeof raw !== 'boolean') throw new ToolError('invalid_args', `问题 ${question.id} 需要是/否回答`)
    return raw
  }

  if (question.type === 'text') {
    if (raw === undefined || raw === null) return missing()
    if (typeof raw !== 'string') throw new ToolError('invalid_args', `问题 ${question.id} 需要文本回答`)
    const text = raw.trim()
    if (!text) return missing()
    return boundedText(text, question.id)
  }

  const labels = new Set((question.options ?? []).map((option) => option.label))
  const pick = (item: unknown): string => {
    if (typeof item !== 'string') throw new ToolError('invalid_args', `问题 ${question.id} 的答案无效`)
    const text = item.trim()
    if (!labels.has(text) && !question.allow_other) {
      throw new ToolError('invalid_args', `问题 ${question.id} 的答案不在选项内`)
    }
    return boundedText(text, question.id)
  }

  if (question.type === 'single') {
    if (raw === undefined || raw === null || raw === '') return missing()
    return pick(raw) || missing()
  }

  if (raw === undefined || raw === null) return missing()
  if (!Array.isArray(raw)) throw new ToolError('invalid_args', `问题 ${question.id} 需要数组形式的多选答案`)
  const values = [...new Set(raw.map(pick).filter(Boolean))]
  return values.length > 0 ? values : missing()
}

function boundedText(text: string, id: string): string {
  if (text.length > MAX_TEXT_CHARS) {
    throw new ToolError('invalid_args', `问题 ${id} 的回答过长（上限 ${MAX_TEXT_CHARS} 字符）`)
  }
  return text
}

async function waitForAnswer(
  handler: AskUserHandler,
  request: AskUserRequest,
  context: ToolContext,
  timeoutMs: number
): Promise<AskUserResponse> {
  let timer: NodeJS.Timeout | undefined
  // 等待用户期间暂停 Agent 整体超时计时。
  context.onApprovalStart?.()
  try {
    return await Promise.race([
      Promise.resolve(handler(request, context)),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          reject(new ToolError('timeout', '等待用户回答超时'))
        }, timeoutMs)
        timer.unref()
      })
    ])
  } finally {
    if (timer) clearTimeout(timer)
    context.onApprovalEnd?.()
  }
}
