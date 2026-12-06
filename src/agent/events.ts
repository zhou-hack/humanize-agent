import type { ToolCall, ToolResult } from '../tools/tool_calling/types.js'

export type WorkerStatus = 'queued' | 'running' | 'waiting' | 'done' | 'blocked' | 'cancelled' | 'failed'

export type TeamMessageKind = 'task' | 'report' | 'ask' | 'chat' | 'system'

/** 频道消息：from 为 'user'、'lead' 或成员 id；to 为 'all' 或接收方 id 的数组（成员 id，或 'lead'）。 */
export interface TeamMessage {
  id: string
  teamRunId: string
  from: string
  to: 'all' | string[]
  kind: TeamMessageKind
  content: string
  /** 发送方发送时是否已接触不可信内容。 */
  tainted: boolean
  createdAt: number
  /** 成员回应的是哪条消息。 */
  replyTo?: string
  /** 私聊：只投递给一个接收方，主管和用户可查看，其它成员看不到。 */
  private?: boolean
}

/** 团队事件：编排器在主管运行期间抛出，与 Agent 自身事件走同一个回调。 */
export type TeamEvent =
  | { type: 'agent_spawned'; agentId: string; model: string; role: string; task: string }
  | {
      type: 'agent_status'
      agentId: string
      status: WorkerStatus
      usage: { inputTokens: number; outputTokens: number }
    }
  | { type: 'team_message'; message: TeamMessage }

/** 一次运行对外抛出的事件；agentId 区分主管（'lead'）与成员。 */
export type AgentEvent =
  | { type: 'text_delta'; agentId: string; text: string }
  | { type: 'thinking_delta'; agentId: string; text: string }
  | { type: 'tool_call'; agentId: string; round: number; call: ToolCall }
  | { type: 'tool_result'; agentId: string; round: number; toolUseId: string; result: ToolResult }
  /** 一次流式 LLM 调用结束后的生成速度素材：输出 token 数与「首个增量到达 → 调用结束」的毫秒数。 */
  | { type: 'llm_speed'; agentId: string; outputTokens: number; generationMs: number }
  | { type: 'context_compacting'; agentId: string; percent: number }
  | { type: 'context_compacted'; agentId: string; before: number; after: number; window: number }
  | TeamEvent
