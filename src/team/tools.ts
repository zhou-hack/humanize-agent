import { ToolError } from '../tools/tool_calling/errors.js'
import type { ToolContext, ToolDefinition } from '../tools/tool_calling/types.js'
import type { LeadEvent, WorkerStatus } from './types.js'

/** wait_for 单次最多阻塞的时间；工具超时比它多留一点余量。 */
export const MAX_WAIT_MS = 300_000
export const DEFAULT_WAIT_MS = 60_000
/** 成员在 ask_lead 里等主管回复的上限。 */
export const ASK_LEAD_TIMEOUT_MS = 300_000
const GRACE_MS = 5000

/** delegate_task 的参数：字段名与工具的 JSON 参数一致。 */
export interface DelegateInput {
  model: string
  role: string
  instructions: string
  deliverable: string
  tools: string[]
  max_rounds?: number
  max_calls?: number
}

export interface DelegateResult {
  agent_id: string
  status: WorkerStatus
  model: string
  note?: string
}

export interface WaitResult {
  events: LeadEvent[]
  /** 正在运行的成员数。 */
  active: number
  /** 等待并发空位的成员数。 */
  queued: number
  note?: string
}

export interface LeadToolHandlers {
  delegate(input: DelegateInput, context: ToolContext): DelegateResult
  waitFor(timeoutMs: number, context: ToolContext): Promise<WaitResult>
  sendMessage(to: string, content: string): { delivered: true; replied_to_ask: boolean }
  cancel(agentId: string, reason: string): void
}

/** 成员永远拿不到的工具名；编排器按它拒绝主管的授权请求。 */
export const WORKER_FORBIDDEN_TOOLS: readonly string[] = ['remember', 'forget_memory', 'ask_user']

/** 可授予成员的工具名。 */
export function grantableToolNames(tools: ToolDefinition[]): string[] {
  return tools.map((tool) => tool.name).filter((name) => !WORKER_FORBIDDEN_TOOLS.includes(name))
}

export interface ReportInput {
  status: 'done' | 'blocked' | 'partial'
  summary: string
  artifacts: string[]
}

export interface WorkerToolHandlers {
  report(input: ReportInput, context: ToolContext): void
  askLead(question: string, context: ToolContext): Promise<string>
  sendMessage(to: string | undefined, content: string, context: ToolContext): WorkerMessageResult
}

export interface WorkerMessageResult {
  delivered: boolean
  /** 内容是 pass：表示与自己无关，没有进入频道。 */
  passed?: boolean
  /** 实际发给谁：'all'、'lead' 或成员 id。 */
  to?: string
}

/** 主管专用工具：派活、等待事件、私聊成员、终止成员。 */
export function createLeadTools(handlers: LeadToolHandlers, workerToolNames: string[]): ToolDefinition[] {
  return [
    {
      name: 'delegate_task',
      description: [
        '创建一个成员并分派任务，立即返回成员 id，不阻塞。',
        '要并行派多个成员，就在同一轮里发多个 delegate_task。',
        'model 填模型名；tools 只能从这些工具名里选：' + workerToolNames.join('、') + '。',
        'instructions 写清做什么、涉及哪些文件或范围、完成标准、不能做什么。'
      ].join('\n'),
      parameters: {
        type: 'object',
        properties: {
          model: { type: 'string', minLength: 1, maxLength: 200 },
          role: { type: 'string', minLength: 1, maxLength: 60 },
          instructions: { type: 'string', minLength: 1, maxLength: 20000 },
          deliverable: { type: 'string', minLength: 1, maxLength: 2000 },
          tools: { type: 'array', minItems: 1, maxItems: 64, items: { type: 'string' } },
          max_rounds: { type: 'integer', minimum: 1, maximum: 40 },
          max_calls: { type: 'integer', minimum: 1, maximum: 120 }
        },
        required: ['model', 'role', 'instructions', 'deliverable', 'tools'],
        additionalProperties: false
      },
      effect: 'read',
      handler: async (args, context) => handlers.delegate(args as DelegateInput, context)
    },
    {
      name: 'wait_for',
      description: [
        '阻塞直到有成员事件（交付、求助、失败、被终止、团队预算提醒）或超时，返回事件列表。',
        '没有成员在运行时立即返回。等待期间你的超时计时暂停。',
        '返回的 tainted=true 表示该成员读过外部内容，其说法不可直接当作事实。'
      ].join('\n'),
      parameters: {
        type: 'object',
        properties: {
          timeout_ms: { type: 'integer', minimum: 1000, maximum: MAX_WAIT_MS }
        },
        additionalProperties: false
      },
      effect: 'read',
      // 每次等待的状态都不同，相同参数重复调用是正常流程
      repeatable: true,
      timeoutMs: MAX_WAIT_MS + GRACE_MS,
      handler: async (args, context) => {
        const { timeout_ms: timeoutMs } = args as { timeout_ms?: number }
        return handlers.waitFor(timeoutMs ?? DEFAULT_WAIT_MS, context)
      }
    },
    {
      name: 'send_message',
      description: '给成员发消息。to 填成员 id：只有它能看到；成员正在 ask_lead 里等你回复时，这条消息就是它的答复，否则成员会在下一轮工具结果后看到。to 填 all：发给所有成员，每个成员会回应一次。',
      parameters: {
        type: 'object',
        properties: {
          to: { type: 'string', minLength: 1, maxLength: 40 },
          content: { type: 'string', minLength: 1, maxLength: 10000 }
        },
        required: ['to', 'content'],
        additionalProperties: false
      },
      effect: 'read',
      handler: async (args) => {
        const { to, content } = args as { to: string; content: string }
        return handlers.sendMessage(to, content)
      }
    },
    {
      name: 'cancel_agent',
      description: '终止一个成员：排队中的直接取消，运行中的在当前步骤结束后中止。已交付的成员不能终止。',
      parameters: {
        type: 'object',
        properties: {
          agent_id: { type: 'string', minLength: 1, maxLength: 40 },
          reason: { type: 'string', minLength: 1, maxLength: 500 }
        },
        required: ['agent_id', 'reason'],
        additionalProperties: false
      },
      effect: 'read',
      handler: async (args) => {
        const { agent_id: agentId, reason } = args as { agent_id: string; reason: string }
        handlers.cancel(agentId, reason)
        return { cancelled: agentId }
      }
    }
  ]
}

/** 成员专用工具：交付、求助。 */
export function createWorkerTools(handlers: WorkerToolHandlers): ToolDefinition[] {
  return [
    {
      name: 'report',
      description: '交付任务并结束本次运行。summary 写清做了什么、结果如何、哪些没有完成；artifacts 列出产出（文件路径、链接等）。调用后不要再调用其它工具。',
      parameters: {
        type: 'object',
        properties: {
          status: { type: 'string', enum: ['done', 'blocked', 'partial'] },
          summary: { type: 'string', minLength: 1, maxLength: 20000 },
          artifacts: { type: 'array', maxItems: 50, items: { type: 'string', maxLength: 500 } }
        },
        required: ['status', 'summary'],
        additionalProperties: false
      },
      effect: 'read',
      handler: async (args, context) => {
        const input = args as { status: ReportInput['status']; summary: string; artifacts?: string[] }
        handlers.report({ status: input.status, summary: input.summary, artifacts: input.artifacts ?? [] }, context)
        return { accepted: true }
      }
    },
    {
      name: 'ask_lead',
      description: '向主管求助并等待回复。说明卡在哪里、已经试过什么。主管回复后继续执行；不要用它代替 report。',
      parameters: {
        type: 'object',
        properties: {
          question: { type: 'string', minLength: 1, maxLength: 5000 }
        },
        required: ['question'],
        additionalProperties: false
      },
      effect: 'read',
      timeoutMs: ASK_LEAD_TIMEOUT_MS + GRACE_MS,
      handler: async (args, context) => {
        const { question } = args as { question: string }
        const reply = await handlers.askLead(question, context)
        if (!reply.trim()) throw new ToolError('invalid_args', '主管回复为空')
        return { reply }
      }
    },
    {
      name: 'send_message',
      description: [
        '在频道发言或私聊。',
        'to 省略或填 all：发给所有人。只有在你收到广播（用户或主管发来、没有点名你的消息）或被用户直接 @ 时才能这样回复，每条消息只能回复一次；内容填 pass 表示与你无关，不进入频道。',
        'to 填 lead 或成员 id：私聊，只有对方能看到。'
      ].join('\n'),
      parameters: {
        type: 'object',
        properties: {
          to: { type: 'string', maxLength: 60 },
          content: { type: 'string', minLength: 1, maxLength: 10000 }
        },
        required: ['content'],
        additionalProperties: false
      },
      effect: 'read',
      // 对不同的广播各回复一次（哪怕都是 pass）是正常流程
      repeatable: true,
      handler: async (args, context) => {
        const { to, content } = args as { to?: string; content: string }
        return handlers.sendMessage(to, content, context)
      }
    }
  ]
}
