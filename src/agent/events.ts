import type { ToolCall, ToolResult } from '../tools/tool_calling/types.js'

export type WorkerStatus = 'queued' | 'running' | 'waiting' | 'paused' | 'done' | 'blocked' | 'cancelled' | 'failed'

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
      /** 成员被换模型接管后带上新的模型名。 */
      model?: string
    }
  | { type: 'team_message'; message: TeamMessage }
  /** 系统规则判定成员疑似卡住；主管在 wait_for 里收到带轨迹的同名事件。 */
  | { type: 'stall_alert'; agentId: string; role: string; reasons: string[] }
  /** 主管对成员的一次介入。 */
  | { type: 'intervention'; agentId: string; role: string; mode: string; summary: string; model?: string }
  /** 主管对一次交付的评价，已写入团队履历。 */
  | {
      type: 'agent_review'
      agentId: string
      role: string
      model: string
      accepted: boolean
      score: number
      taskTag: string
      lesson: string
    }

/** 一次运行对外抛出的事件；agentId 区分主管（'lead'）与成员。 */
export type AgentEvent =
  | { type: 'text_delta'; agentId: string; text: string }
  | { type: 'thinking_delta'; agentId: string; text: string }
  | { type: 'tool_call'; agentId: string; round: number; call: ToolCall }
  | { type: 'tool_result'; agentId: string; round: number; toolUseId: string; result: ToolResult }
  /**
   * 一批工具调用执行并回传后：本批是否全部失败、是否有写操作成功、
   * 累计拦截的重复调用次数与累计用量。卡住检测只读这些信号，不额外调用模型。
   */
  | {
      type: 'round_end'
      agentId: string
      round: number
      failed: boolean
      wrote: boolean
      /** 累计拦截的重复调用次数。 */
      duplicates: number
      /** 累计实际执行的工具调用次数。 */
      calls: number
      usage: { inputTokens: number; outputTokens: number }
      /** 到这一轮为止是否执行过返回不可信内容的工具。 */
      untrustedSeen: boolean
    }
  /** 一次流式 LLM 调用结束后的生成速度素材：输出 token 数与「首个增量到达 → 调用结束」的毫秒数。 */
  | { type: 'llm_speed'; agentId: string; outputTokens: number; generationMs: number }
  | { type: 'context_compacting'; agentId: string; percent: number }
  | { type: 'context_compacted'; agentId: string; before: number; after: number; window: number }
  | TeamEvent
