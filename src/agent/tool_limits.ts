import { failure, ToolError } from '../tools/tool_calling/errors.js'
import type { ToolCall, ToolResult } from '../tools/tool_calling/types.js'

/** 一次任务最多的工具调用批数。 */
export const MAX_TOOL_ROUNDS = 8
/** 一次任务最多实际执行的工具调用次数（被拒绝的不计入）。 */
export const MAX_TOOL_CALLS = 20
/** 同一批里最多并行执行的工具调用数。 */
export const MAX_PARALLEL_TOOL_CALLS = 6

export interface ToolLimits {
  maxRounds: number
  maxCalls: number
  maxParallel: number
}

export const DEFAULT_TOOL_LIMITS: ToolLimits = {
  maxRounds: MAX_TOOL_ROUNDS,
  maxCalls: MAX_TOOL_CALLS,
  maxParallel: MAX_PARALLEL_TOOL_CALLS
}

export interface PlannedCall {
  call: ToolCall
  /** 有值表示这个调用不会执行，直接把它作为结果回给模型。 */
  rejected?: ToolResult
}

const REPLAY_CHARS = 1500

/**
 * 一次任务内的工具预算：限制单批并行数与总调用次数，并拦截重复调用。
 * 被拒绝的调用不执行，但仍返回结构化的错误结果，保证每个 tool_use 都有对应的 tool_result。
 */
export class ToolBudget {
  private executed = 0
  private duplicateCount = 0
  private readonly seen = new Map<string, ToolResult>()

  constructor(
    readonly limits: ToolLimits = DEFAULT_TOOL_LIMITS,
    /** 这些工具名相同参数的重复调用不拦截（仍计入总次数）。 */
    private readonly repeatable: ReadonlySet<string> = new Set()
  ) {}

  get used(): number {
    return this.executed
  }

  /** 累计拦截的重复调用次数（卡住检测的信号之一）。 */
  get duplicates(): number {
    return this.duplicateCount
  }

  get exhausted(): boolean {
    return this.executed >= this.limits.maxCalls
  }

  /** 把一批调用拆成「可执行」和「被拒绝」两类，保持原有顺序。 */
  plan(calls: ToolCall[]): PlannedCall[] {
    const batchKeys = new Set<string>()
    let allowed = 0
    return calls.map((call): PlannedCall => {
      const key = callKey(call)
      const previous = this.repeatable.has(call.name) ? undefined : this.seen.get(key)
      if (previous) {
        this.duplicateCount += 1
        return { call, rejected: duplicateResult(previous) }
      }
      if (batchKeys.has(key)) {
        return { call, rejected: reject('本批中已有完全相同的调用，不重复执行，请使用那一个的结果。', false) }
      }
      if (allowed >= this.limits.maxParallel) {
        return {
          call,
          rejected: reject(`单批并行调用上限为 ${this.limits.maxParallel} 个，这个调用未执行；需要的话请在下一轮再发。`, true)
        }
      }
      if (this.executed + allowed >= this.limits.maxCalls) {
        return {
          call,
          rejected: reject(`本次任务的工具调用次数已达上限（${this.limits.maxCalls} 次），这个调用未执行；请根据已有结果直接回答。`, false)
        }
      }
      allowed += 1
      batchKeys.add(key)
      return { call }
    })
  }

  /** 记录一次已执行的调用；可重试的失败（如超时）不进入重复拦截，允许再试一次。 */
  record(call: ToolCall, result: ToolResult): void {
    this.executed += 1
    if (this.repeatable.has(call.name)) return
    if (!result.ok && result.error.retryable) return
    this.seen.set(callKey(call), result)
  }
}

function reject(message: string, retryable: boolean): ToolResult {
  return failure(new ToolError('limit_exceeded', message, retryable))
}

function duplicateResult(previous: ToolResult): ToolResult {
  if (previous.ok) {
    return reject(
      `本次任务已用相同参数调用过这个工具，结果不会变化，请直接使用上次的结果：${clip(JSON.stringify(previous.data))}`,
      false
    )
  }
  return reject(
    `本次任务已用相同参数调用过这个工具且失败：${previous.error.message} 请换一种思路，或如实告诉用户无法完成。`,
    false
  )
}

function clip(text: string | undefined): string {
  const value = text ?? 'null'
  return value.length > REPLAY_CHARS ? `${value.slice(0, REPLAY_CHARS)}…（已截断）` : value
}

function callKey(call: ToolCall): string {
  return `${call.name}\u0000${stableStringify(call.arguments)}`
}

/** 键排序后的 JSON，使参数顺序不同的相同调用得到同一个键。 */
function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`
  if (value && typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`)
    return `{${entries.join(',')}}`
  }
  return JSON.stringify(value) ?? 'undefined'
}
