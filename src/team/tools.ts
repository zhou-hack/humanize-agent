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
  /** 预估耗时（毫秒）；成员运行超过它会触发卡住告警。 */
  estimate_ms?: number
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
  inspect(agentId: string, steps: number, context: ToolContext): AgentInspection
  intervene(input: InterveneInput, context: ToolContext): Promise<InterveneResult>
  review(input: ReviewInput, context: ToolContext): ReviewResult
  requestReview(input: RequestReviewInput, context: ToolContext): DelegateResult
}

/** review_result 的参数：字段名与工具的 JSON 参数一致。 */
export interface ReviewInput {
  agent_id: string
  accepted: boolean
  score: number
  task_tag: string
  lesson?: string
  /** 审查过这次交付的审查员 id（request_review 返回的 agent_id）。 */
  reviewer_id?: string
  /** 是否采纳了审查意见；填了 reviewer_id 才有意义。 */
  review_adopted?: boolean
}

export interface ReviewResult {
  agent_id: string
  model: string
  recorded: true
  tokens: number
  /** 按单价估算的费用（美元）；没填单价时没有这一项。 */
  cost?: number
  note?: string
}

/** request_review 的参数：字段名与工具的 JSON 参数一致。 */
export interface RequestReviewInput {
  agent_id: string
  /** 审查员的模型名；缺省时优先选与被审成员不同厂商的模型。 */
  model?: string
  /** 审查重点。 */
  focus?: string
}

/** inspect_agent 的结果：成员的最近轨迹。 */
export interface AgentInspection {
  agent_id: string
  role: string
  model: string
  status: WorkerStatus
  /** 第几轮、是否交付、已经用了多少轮和多少次工具调用。 */
  round: number
  tool_calls: number
  interventions: number
  /** 用 renderTranscript 压缩后的最近轨迹（思考摘要、工具调用、结果）。 */
  transcript: string
  note?: string
}

export type InterveneMode =
  | 'hint'
  | 'tool'
  | 'pause'
  | 'resume'
  | 'takeover'
  | 'escalate'
  | 'replace'

/** intervene 的参数：字段名与工具的 JSON 参数一致。 */
export interface InterveneInput {
  agent_id: string
  mode: InterveneMode
  /** hint：给成员的分析和指示。 */
  instruction?: string
  /** tool：代成员执行的一次工具调用。 */
  tool?: string
  arguments?: Record<string, unknown>
  /** escalate：换成的模型名；缺省时换成主管的模型。 */
  model?: string
  /** replace：新成员的模型名、角色、任务说明、交付物和工具。 */
  replacement?: {
    model: string
    role?: string
    instructions?: string
    deliverable?: string
    tools?: string[]
  }
  reason?: string
}

export interface InterveneResult {
  agent_id: string
  mode: InterveneMode
  /** 实际发生了什么，供主管确认。 */
  outcome: string
  /** takeover / escalate / replace 后的成员 id 和模型。 */
  model?: string
  new_agent_id?: string
  /** 这个成员已被介入几次、还能用 hint / tool 介入几次。 */
  interventions: number
  remaining: number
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
        'instructions 写清做什么、涉及哪些文件或范围、完成标准、不能做什么。',
        'estimate_ms 可填预估耗时，成员运行超过它会收到卡住告警（stall_alert）。',
        'report、ask_lead、send_message 是每个成员自带的，不用也不能写进 tools；成员可以用 send_message 私聊你或在群里回复。'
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
          max_calls: { type: 'integer', minimum: 1, maximum: 120 },
          estimate_ms: { type: 'integer', minimum: 10000, maximum: 3600000 }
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
    },
    {
      name: 'inspect_agent',
      description: '读取一个成员最近 N 步执行轨迹（它的输出、工具调用与结果），用于判断它卡在哪里、是否需要介入。',
      parameters: {
        type: 'object',
        properties: {
          agent_id: { type: 'string', minLength: 1, maxLength: 40 },
          steps: { type: 'integer', minimum: 1, maximum: 20 }
        },
        required: ['agent_id'],
        additionalProperties: false
      },
      effect: 'read',
      // 每次读取的轨迹都不同，相同参数重复调用是正常流程
      repeatable: true,
      handler: async (args, context) => {
        const { agent_id: agentId, steps } = args as { agent_id: string; steps?: number }
        return handlers.inspect(agentId, steps ?? 6, context)
      }
    },
    {
      name: 'intervene',
      description: [
        '介入一个卡住或跑偏的成员。',
        'hint：把你的分析和指示插入成员上下文，成员在下一轮看到；',
        'tool：代成员执行一次工具调用（tool 与 arguments），在成员的权限和工具集下执行，调用与结果插入成员上下文，不计入成员的预算；',
        'pause / resume：在成员下一轮开始前暂停或恢复它；',
        'takeover：你自己接手这个成员剩余的工作；',
        'escalate：换成另一个模型继续（model 指定模型名，缺省换成你的模型）；',
        'replace：终止它并用 replacement 新派一个成员从头做。',
        'hint 和 tool 每个成员最多 3 次；超出后只能用 takeover、escalate、replace 或 cancel_agent。'
      ].join('\n'),
      parameters: {
        type: 'object',
        properties: {
          agent_id: { type: 'string', minLength: 1, maxLength: 40 },
          mode: { type: 'string', enum: ['hint', 'tool', 'pause', 'resume', 'takeover', 'escalate', 'replace'] },
          instruction: { type: 'string', minLength: 1, maxLength: 10000 },
          tool: { type: 'string', minLength: 1, maxLength: 100 },
          arguments: { type: 'object' },
          model: { type: 'string', minLength: 1, maxLength: 200 },
          replacement: {
            type: 'object',
            properties: {
              model: { type: 'string', minLength: 1, maxLength: 200 },
              role: { type: 'string', minLength: 1, maxLength: 60 },
              instructions: { type: 'string', minLength: 1, maxLength: 20000 },
              deliverable: { type: 'string', minLength: 1, maxLength: 2000 },
              tools: { type: 'array', minItems: 1, maxItems: 64, items: { type: 'string' } }
            },
            required: ['model'],
            additionalProperties: false
          },
          reason: { type: 'string', maxLength: 500 }
        },
        required: ['agent_id', 'mode'],
        additionalProperties: false
      },
      effect: 'read',
      // 每次介入的对象和内容都不同，相同参数重复调用是正常流程
      repeatable: true,
      timeoutMs: ASK_LEAD_TIMEOUT_MS + GRACE_MS,
      handler: async (args, context) => handlers.intervene(args as InterveneInput, context)
    },
    ...createReviewTools(handlers)
  ]
}

/** 评价与审查：写履历、派只读审查员。 */
function createReviewTools(handlers: LeadToolHandlers): ToolDefinition[] {
  return [
    {
      name: 'review_result',
      description: [
        '评价一个已结束成员的交付，写入团队履历：accepted 是否验收、score 1-5 分、task_tag 任务类型（如「前端改动」「调研」「重构」，同类任务用同一个词）、lesson 一句经验（这个模型在这类任务上哪里好、哪里要注意）。',
        '每个成员只能评价一次，还在运行的成员不能评价。评价只写事实，写进去的经验会出现在以后派活的参考里。',
        '请求过审查的，填 reviewer_id 和 review_adopted 记下是否采纳了审查意见。'
      ].join('\n'),
      parameters: {
        type: 'object',
        properties: {
          agent_id: { type: 'string', minLength: 1, maxLength: 40 },
          accepted: { type: 'boolean' },
          score: { type: 'integer', minimum: 1, maximum: 5 },
          task_tag: { type: 'string', minLength: 1, maxLength: 30 },
          lesson: { type: 'string', maxLength: 300 },
          reviewer_id: { type: 'string', minLength: 1, maxLength: 40 },
          review_adopted: { type: 'boolean' }
        },
        required: ['agent_id', 'accepted', 'score', 'task_tag'],
        additionalProperties: false
      },
      effect: 'read',
      handler: async (args, context) => handlers.review(args as ReviewInput, context)
    },
    {
      name: 'request_review',
      description: [
        '派一个只读审查员审查某个成员的交付，立即返回审查员 id，结论在 wait_for 的 report 事件里（第一行是结论，其后是问题清单）。',
        '审查员只有读取类工具，不会改动任何东西。不指定 model 时，优先选与被审成员不同厂商的模型：不同模型的错误更不容易重叠。',
        '是否采纳审查意见由你决定。'
      ].join('\n'),
      parameters: {
        type: 'object',
        properties: {
          agent_id: { type: 'string', minLength: 1, maxLength: 40 },
          model: { type: 'string', minLength: 1, maxLength: 200 },
          focus: { type: 'string', minLength: 1, maxLength: 2000 }
        },
        required: ['agent_id'],
        additionalProperties: false
      },
      effect: 'read',
      handler: async (args, context) => handlers.requestReview(args as RequestReviewInput, context)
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
