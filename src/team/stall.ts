/** 卡住检测的阈值；编排器按这些规则判定，不额外调用模型。 */
export interface StallThresholds {
  /** ToolBudget 拦截的重复调用次数达到这个值算重复调用。 */
  repeat: number
  /** 连续这么多批工具调用全部失败算连续失败（早于 Agent 的 3 批硬停）。 */
  failBatches: number
  /** 连续这么多轮只读、无写入、无 report 算无进展。 */
  noProgress: number
  /** 轮数或调用次数用掉这个比例仍未交付算预算消耗。 */
  budgetRatio: number
  /** 同一成员两次告警至少间隔的轮数。 */
  debounce: number
  /** 单个成员最多被介入的次数；超出后主管只能接管、换人或终止。 */
  maxInterventions: number
}

export const DEFAULT_STALL_THRESHOLDS: StallThresholds = {
  repeat: 2,
  failBatches: 2,
  noProgress: 3,
  budgetRatio: 0.7,
  debounce: 2,
  maxInterventions: 3
}

/** 一批工具调用结束后的信号，来自 Agent 的 round_end 事件。 */
export interface RoundSignal {
  round: number
  /** 这一批是否全部失败。 */
  failed: boolean
  /** 这一批是否有写操作成功。 */
  wrote: boolean
  /** 累计拦截的重复调用次数。 */
  duplicates: number
  /** 累计实际执行的工具调用次数。 */
  calls: number
  /** 累计用量。 */
  usage: { inputTokens: number; outputTokens: number }
}

/** 成员预算里与「预算消耗」有关的两个上限。 */
export interface BudgetLimits {
  maxRounds: number
  maxCalls: number
}

/**
 * 单个成员的卡住检测状态。
 * 每批工具调用后喂入信号；返回要告警的原因列表（空数组表示正常）。
 * 去抖：两次告警至少间隔 `debounce` 轮；预算类信号只告警一次。
 */
export class StallDetector {
  private failedBatches = 0
  private idleRounds = 0
  private lastAlertRound = 0
  private budgetAlerted = false
  private interventions = 0

  constructor(private readonly thresholds: StallThresholds = DEFAULT_STALL_THRESHOLDS) {}

  /** 这个成员已经被介入过几次。 */
  get interventionCount(): number {
    return this.interventions
  }

  /** 还能用 hint / tool 介入；超出后主管只能接管、换人或终止。 */
  get canIntervene(): boolean {
    return this.interventions < this.thresholds.maxInterventions
  }

  /** hint / tool 还能用几次。 */
  get remaining(): number {
    return Math.max(0, this.thresholds.maxInterventions - this.interventions)
  }

  /** 单个成员最多被介入的次数。 */
  get maxInterventions(): number {
    return this.thresholds.maxInterventions
  }

  /** 记一次介入。 */
  recordIntervention(): void {
    this.interventions += 1
  }

  /** 成员主动求助或交付 blocked：下一次告警不受去抖限制。 */
  escalate(): void {
    this.lastAlertRound = 0
  }

  /**
   * 喂入一批工具调用的信号，返回要告警的原因。
   * 有进展（有写操作或不再失败）会清零无进展与连续失败的计数。
   */
  feed(signal: RoundSignal, limits: BudgetLimits): string[] {
    this.failedBatches = signal.failed ? this.failedBatches + 1 : 0
    this.idleRounds = signal.wrote ? 0 : this.idleRounds + 1

    const reasons: string[] = []
    const budgetUsed = signal.round / limits.maxRounds >= this.thresholds.budgetRatio
      || signal.calls / limits.maxCalls >= this.thresholds.budgetRatio
    if (signal.duplicates >= this.thresholds.repeat) reasons.push(`重复调用 ${signal.duplicates} 次`)
    if (this.failedBatches >= this.thresholds.failBatches) {
      reasons.push(`连续 ${this.failedBatches} 批工具调用全部失败`)
    }
    if (this.idleRounds >= this.thresholds.noProgress) {
      reasons.push(`连续 ${this.idleRounds} 轮只读、无写入`)
    }
    // 预算类信号只告警一次，之后主管已经知道
    if (budgetUsed && !this.budgetAlerted) reasons.push(`已用 ${Math.round(Math.max(signal.round / limits.maxRounds, signal.calls / limits.maxCalls) * 100)}% 预算仍未交付`)
    if (reasons.length === 0) return []

    const firstAlert = this.lastAlertRound === 0
    if (!firstAlert && signal.round - this.lastAlertRound < this.thresholds.debounce) return []
    this.lastAlertRound = signal.round
    this.budgetAlerted = this.budgetAlerted || budgetUsed
    return reasons
  }

  /** 墙钟超过派活时预估的时间；只告警一次。 */
  checkDeadline(elapsedMs: number, estimateMs: number): string[] {
    if (this.budgetAlerted || elapsedMs < estimateMs) return []
    this.budgetAlerted = true
    return [`已运行 ${Math.round(elapsedMs / 1000)} 秒，超过预估的 ${Math.round(estimateMs / 1000)} 秒`]
  }
}
