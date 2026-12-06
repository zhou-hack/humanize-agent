import type { LlmClient } from '../llm/types.js'

export type { AgentEvent, TeamEvent, TeamMessage, TeamMessageKind, WorkerStatus } from '../agent/events.js'

export type ModelTier = 'cheap' | 'standard' | 'strong'

/** 一个可用模型的档案摘要（不含 Key），写给主管派活参考。 */
export interface ModelInfo {
  model: string
  label: string
  /** 协议厂商；不同厂商的模型错误更不容易重叠，异构审查据此挑人。 */
  vendor: string
  tier: ModelTier
  notes: string
  /** 每百万 token 的单价（美元）；没填为 null。 */
  inputPrice: number | null
  outputPrice: number | null
  /** 是否是主管档案。 */
  lead: boolean
}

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
  /** 成员在频道发言或私聊主管。 */
  | {
      type: 'worker_message'
      agentId: string
      role: string
      content: string
      to: 'all' | string[]
      roles: string[]
      tainted: boolean
    }
  /** 用户在运行中发到频道的消息：@ 到的成员已直接收到并抄送主管，没有 @ 的发给所有人。 */
  | { type: 'user_message'; content: string; to: 'all' | string[]; roles: string[] }
  | { type: 'failed'; agentId: string; role: string; error: string }
  | { type: 'cancelled'; agentId: string; role: string; reason: string }
  | { type: 'budget'; reason: string }
  /** 系统规则判定成员疑似卡住：附信号原因和压缩后的最近轨迹。 */
  | {
      type: 'stall_alert'
      agentId: string
      role: string
      reasons: string[]
      transcript: string
      /** 这个成员已经被介入过几次、还能用 hint / tool 介入几次。 */
      interventions: number
      maxInterventions: number
    }

/**
 * 团队运行依赖的外部能力：成员按模型名取客户端，并发上限来自团队设置。
 * 每次读取都取当前值，设置变更后无需重建编排器。
 */
export interface TeamProvider {
  /** 按模型名取成员客户端；模型名为空或尚未配置模型时抛错。 */
  client(model: string): LlmClient
  /** 该模型的上下文窗口（token）；返回 undefined 时成员不做上下文压缩。 */
  contextTokens(model: string): number | undefined
  /** 已单独配置的成员模型名。 */
  models(): string[]
  /** 全部档案的摘要（含主管档案）；没有档案概念时返回空数组。 */
  modelInfos(): ModelInfo[]
  maxConcurrentWorkers(): number
  maxWorkersPerTask(): number
  /** 主管档案的模型名：takeover 时用它接手成员剩余的工作。 */
  leadModel(): string
  /** 主管档案的客户端。 */
  leadClient(): LlmClient
}
