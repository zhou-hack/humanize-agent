import type { LlmClient } from '../llm/types.js'

export type { AgentEvent, TeamEvent, TeamMessage, TeamMessageKind, WorkerStatus } from '../agent/events.js'

/** 主管在 wait_for 里收到的事件。 */
export type LeadEvent =
  | {
      type: 'report'
      agentId: string
      role: string
      status: 'done' | 'blocked' | 'partial'
      summary: string
      artifacts: string[]
      tainted: boolean
    }
  | { type: 'ask_lead'; agentId: string; role: string; question: string; tainted: boolean }
  | { type: 'failed'; agentId: string; role: string; error: string }
  | { type: 'cancelled'; agentId: string; role: string; reason: string }
  | { type: 'budget'; reason: string }

/** 按模型名取成员客户端；成员直接用模型名指定。 */
export interface TeamModelResolver {
  client(model: string): LlmClient
  contextTokens(model: string): number
  /** 已单独配置的成员模型名；空表示任意模型名都可尝试（沿用主管的协议与 Key）。 */
  models(): string[]
}
