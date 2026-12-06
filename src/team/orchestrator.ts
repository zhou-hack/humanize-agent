import { randomUUID } from 'node:crypto'
import {
  Agent,
  MAX_PARALLEL_TOOL_CALLS,
  type AgentEvent,
  type AgentRunResult,
  type Interjection
} from '../agent/index.js'
import { renderPrompt } from '../prompt/loader.js'
import { ToolError } from '../tools/tool_calling/errors.js'
import type { ToolExecutor } from '../tools/tool_calling/executor.js'
import { ToolRegistry } from '../tools/tool_calling/registry.js'
import type { ToolContext, ToolDefinition } from '../tools/tool_calling/types.js'
import type { TeamMessage } from '../agent/events.js'
import type { TeamStore } from './store.js'
import {
  ASK_LEAD_TIMEOUT_MS,
  MAX_WAIT_MS,
  WORKER_FORBIDDEN_TOOLS,
  createLeadTools,
  createWorkerTools,
  grantableToolNames,
  type DelegateInput,
  type DelegateResult,
  type ReportInput,
  type WaitResult
} from './tools.js'
import type { LeadEvent, TeamModelResolver, WorkerStatus } from './types.js'

/** 成员默认预算：沿用单 Agent 的 8 轮 / 20 次；主管可在派活时调整。 */
export const WORKER_TOOL_LIMITS = { maxRounds: 8, maxCalls: 20 }
const MAX_WORKER_ROUNDS = 40
const MAX_WORKER_CALLS = 120
/** 成员单次运行的墙钟上限；等待主管回复期间不计时。 */
export const WORKER_TIMEOUT_MS = 600_000
/** 主管结束后等待成员退出收尾的时间。 */
const SHUTDOWN_GRACE_MS = 5000
const MAX_TASK_CHARS = 20_000

/** 成员永远拿不到的工具：核心记忆写入只有主管能做，成员不能直接问用户。 */
const FORBIDDEN = new Set(WORKER_FORBIDDEN_TOOLS)

export interface TeamOrchestratorOptions {
  store: TeamStore
  /** 成员可用的工具定义（不含团队工具）；按成员被授予的名字挑子集。 */
  workerTools: ToolDefinition[]
  /** 为成员构建执行器；所有执行器必须共用同一把写锁。 */
  createExecutor: (registry: ToolRegistry) => ToolExecutor
  models: TeamModelResolver
  maxConcurrentWorkers: number
  maxWorkersPerTask: number
  /** 团队级总 token 预算；超出后提醒主管收尾。 */
  totalTokenBudget?: number
  /** 成员的固定系统提示（工作区、权限、可用技能），不含团队规则。 */
  workerSystem: string
}

interface Worker {
  id: string
  role: string
  model: string
  instructions: string
  deliverable: string
  toolNames: string[]
  limits: { maxRounds: number; maxCalls: number }
  status: WorkerStatus
  tainted: boolean
  usage: { inputTokens: number; outputTokens: number }
  controller: AbortController | undefined
  inbox: Interjection[]
  /** 成员正在 ask_lead 里等回复时的答复回调。 */
  answer: ((reply: string) => void) | undefined
  report: ReportInput | undefined
  /** 调用 id → 工具名，成员轨迹里记录工具结果时用。 */
  callNames: Map<string, string>
}

export type TeamEventSink = (event: AgentEvent) => void

/**
 * 一次团队运行的编排器：主管的一次任务对应一个实例。
 * 负责成员生命周期、并发排队、事件分发、污染标记传递与团队预算。
 */
export class TeamOrchestrator {
  private readonly workers = new Map<string, Worker>()
  private readonly queue: Worker[] = []
  private readonly pending: LeadEvent[] = []
  private readonly waiters = new Set<(events: LeadEvent[], aborted: boolean) => void>()
  private running = 0
  private teamRunId = ''
  private conversationId: string | null = null
  private budgetNotified = false
  private disposed = false
  /** 成员交付过不可信内容：主管读到后同样不可信。 */
  tainted = false

  constructor(
    private readonly options: TeamOrchestratorOptions,
    private readonly emit: TeamEventSink
  ) {}

  /** 成员可被授予的工具名。 */
  get workerToolNames(): string[] {
    return grantableToolNames(this.options.workerTools)
  }

  /** 已单独配置的成员模型名，供注入主管提示。 */
  get workerModels(): string[] {
    return this.options.models.models()
  }

  /** 把主管工具注册进主管自己的工具表。 */
  registerLeadTools(registry: ToolRegistry): void {
    for (const tool of createLeadTools({
      delegate: (input, context) => this.delegate(input, context),
      waitFor: (timeoutMs, context) => this.waitFor(timeoutMs, context),
      sendMessage: (to, content) => this.sendMessage(to, content),
      cancel: (agentId, reason) => this.cancel(agentId, reason)
    }, this.workerToolNames)) {
      registry.register(tool)
    }
  }

  /** 记录这次团队运行并关联主会话；由会话层在主管开始运行前调用。 */
  begin(conversationId: string | null, task: string): void {
    if (this.teamRunId) return
    this.teamRunId = randomUUID()
    this.conversationId = conversationId
    this.options.store.startRun({
      id: this.teamRunId,
      conversationId,
      task: task.slice(0, MAX_TASK_CHARS),
      status: 'running',
      createdAt: Date.now(),
      endedAt: null
    })
  }

  /** 主管运行结束：中止仍在运行的成员，写回团队运行状态。 */
  async finish(signal: AbortSignal, conversationId: string | null): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    this.conversationId = conversationId ?? this.conversationId

    // 主管已经作答但成员还在跑：中止它们，不在后台留下无人接收的工作
    for (const worker of this.workers.values()) {
      if (worker.status === 'running' || worker.status === 'waiting' || worker.status === 'queued') {
        this.abortWorker(worker, '主管已结束本次运行')
      }
    }
    const deadline = Date.now() + SHUTDOWN_GRACE_MS
    while (this.running > 0 && Date.now() < deadline && !signal.aborted) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    this.flushWaiters(true)
    if (this.teamRunId) {
      this.options.store.endRun(
        this.teamRunId,
        signal.aborted ? 'aborted' : 'done',
        Date.now(),
        this.conversationId
      )
    }
  }

  // ---------- 主管工具的实现 ----------

  delegate(input: DelegateInput, context: ToolContext): DelegateResult {
    if (this.disposed) throw new ToolError('forbidden', '本次团队运行已结束，不能再派活')
    if (this.workers.size >= this.options.maxWorkersPerTask) {
      throw new ToolError('limit_exceeded', `本次任务最多派 ${this.options.maxWorkersPerTask} 个成员`)
    }

    const model = input.model.trim()
    try {
      // 确认模型名可解析；真正的客户端在成员启动时按模型名取
      this.options.models.client(model)
    } catch (error) {
      throw new ToolError('invalid_args', error instanceof Error ? error.message : '模型不可用', false)
    }

    const forbidden = input.tools.filter((name) => FORBIDDEN.has(name))
    if (forbidden.length > 0) {
      throw new ToolError('forbidden', `成员不能使用这些工具：${forbidden.join('、')}`)
    }
    const available = new Set(this.workerToolNames)
    const unknown = [...new Set(input.tools)].filter((name) => !available.has(name))
    if (unknown.length > 0) {
      throw new ToolError('invalid_args', `未知工具：${unknown.join('、')}；可选：${this.workerToolNames.join('、')}`)
    }

    const worker: Worker = {
      id: `w${this.workers.size + 1}-${randomUUID().slice(0, 6)}`,
      role: input.role.trim(),
      model,
      instructions: input.instructions,
      deliverable: input.deliverable,
      toolNames: [...new Set(input.tools)],
      limits: {
        maxRounds: Math.min(input.max_rounds ?? WORKER_TOOL_LIMITS.maxRounds, MAX_WORKER_ROUNDS),
        maxCalls: Math.min(input.max_calls ?? WORKER_TOOL_LIMITS.maxCalls, MAX_WORKER_CALLS)
      },
      status: 'queued',
      tainted: false,
      usage: { inputTokens: 0, outputTokens: 0 },
      controller: undefined,
      inbox: [],
      answer: undefined,
      report: undefined,
      callNames: new Map()
    }
    this.workers.set(worker.id, worker)
    this.queue.push(worker)
    this.options.store.addAgent({
      id: worker.id,
      teamRunId: this.teamRunId,
      role: worker.role,
      model: worker.model,
      instructions: worker.instructions,
      deliverable: worker.deliverable,
      tools: worker.toolNames,
      status: worker.status,
      tainted: false,
      inputTokens: 0,
      outputTokens: 0,
      createdAt: Date.now(),
      endedAt: null
    })
    this.emit({
      type: 'agent_spawned',
      agentId: worker.id,
      model: worker.model,
      role: worker.role,
      task: worker.instructions
    })
    this.publishMessage('lead', worker.id, 'task', worker.instructions, context.untrustedSeen)
    this.setStatus(worker, 'queued')
    this.pump(context.signal)
    return {
      agent_id: worker.id,
      status: worker.status,
      model: worker.model,
      ...(worker.status === 'queued' ? { note: '已达并发上限，成员排队等待空位' } : {})
    }
  }

  async waitFor(timeoutMs: number, context: ToolContext): Promise<WaitResult> {
    const active = this.activeCount()
    const queued = this.queue.length
    if (active === 0 && queued === 0 && this.pending.length === 0) {
      return { events: [], active, queued, note: '没有成员在运行' }
    }

    const collected: LeadEvent[] = this.pending.splice(0)
    if (collected.length === 0) {
      // 等待期间暂停主管的超时计时，和人工审批用同一套机制
      context.onApprovalStart?.()
      try {
        const waited = await this.waitForEvents(Math.min(timeoutMs, MAX_WAIT_MS), context.signal)
        if (waited.aborted) throw new ToolError('internal', '等待已被取消', false)
        collected.push(...waited.events)
      } finally {
        context.onApprovalEnd?.()
      }
    }

    // 成员交付过不可信内容：主管读到后本轮不能写核心记忆
    if (this.tainted) context.untrustedSeen = true
    return { events: collected, active: this.activeCount(), queued: this.queue.length }
  }

  sendMessage(to: string, content: string): { delivered: true; replied_to_ask: boolean } {
    const worker = this.workers.get(to)
    if (!worker) throw new ToolError('not_found', `成员不存在：${to}`)
    if (worker.status !== 'running' && worker.status !== 'waiting') {
      throw new ToolError('conflict', `成员 ${worker.role} 当前不在运行（${worker.status}），消息未送达`)
    }
    this.publishMessage('lead', worker.id, 'chat', content, this.tainted)
    if (worker.answer) {
      const answer = worker.answer
      worker.answer = undefined
      this.setStatus(worker, 'running')
      answer(content)
      return { delivered: true, replied_to_ask: true }
    }
    worker.inbox.push({ from: '主管 · 消息', text: content })
    return { delivered: true, replied_to_ask: false }
  }

  cancel(agentId: string, reason: string): void {
    const worker = this.workers.get(agentId)
    if (!worker) throw new ToolError('not_found', `成员不存在：${agentId}`)
    if (!isActive(worker.status)) {
      throw new ToolError('conflict', `成员 ${worker.role} 已结束（${worker.status}），不能终止`)
    }
    this.abortWorker(worker, reason)
  }

  // ---------- 成员调度 ----------

  /** 正在运行（不含排队）的成员数。 */
  private activeCount(): number {
    let count = 0
    for (const worker of this.workers.values()) {
      if (worker.status === 'running' || worker.status === 'waiting') count += 1
    }
    return count
  }

  private pump(signal: AbortSignal | undefined): void {
    while (this.running < this.options.maxConcurrentWorkers && this.queue.length > 0) {
      const worker = this.queue.shift()
      if (!worker || worker.status !== 'queued') continue
      this.running += 1
      void this.runWorker(worker, signal).catch(() => {
        // 编排器自身的错误（如团队记录写入失败）不应变成未处理的拒绝拖垮进程
      })
    }
  }

  private async runWorker(worker: Worker, parentSignal: AbortSignal | undefined): Promise<void> {
    const controller = new AbortController()
    worker.controller = controller
    const onParentAbort = (): void => controller.abort()
    if (parentSignal?.aborted) controller.abort()
    else parentSignal?.addEventListener('abort', onParentAbort, { once: true })

    try {
      this.setStatus(worker, 'running')
      const result = await this.buildWorkerAgent(worker).run({
        text: taskPrompt(worker),
        signal: controller.signal,
        timeoutMs: WORKER_TIMEOUT_MS,
        onEvent: (event) => this.onWorkerEvent(worker, event)
      })
      this.recordUsage(worker, result)
      if (worker.report || controller.signal.aborted) return
      // 没有 report 就结束了（预算用尽或连续失败）：如实上报失败，不假装完成
      this.pushEvent({
        type: 'failed',
        agentId: worker.id,
        role: worker.role,
        error: result.text.trim() || '成员未交付报告就结束了'
      })
      this.setStatus(worker, 'failed')
    } catch (error) {
      // 主管主动终止或用户停止整棵树：abortWorker / finish 已经记录状态
      if (controller.signal.aborted) return
      this.pushEvent({
        type: 'failed',
        agentId: worker.id,
        role: worker.role,
        error: error instanceof Error ? error.message : '成员运行失败'
      })
      this.setStatus(worker, 'failed')
    } finally {
      parentSignal?.removeEventListener('abort', onParentAbort)
      worker.controller = undefined
      this.running -= 1
      this.pump(parentSignal)
      this.flushWaiters(false)
    }
  }

  private buildWorkerAgent(worker: Worker): Agent {
    const granted = new Set(worker.toolNames)
    const registry = new ToolRegistry([
      ...this.options.workerTools.filter((tool) => granted.has(tool.name)),
      ...createWorkerTools({
        report: (input, context) => this.onReport(worker, input, context),
        askLead: (question, context) => this.onAskLead(worker, question, context)
      })
    ])
    const system = [
      this.options.workerSystem,
      renderPrompt('init/team-worker'),
      renderPrompt('init/tool-guide', {
        maxToolRounds: worker.limits.maxRounds,
        maxToolCalls: worker.limits.maxCalls,
        maxParallel: MAX_PARALLEL_TOOL_CALLS
      })
    ].join('\n')
    return new Agent({
      llm: this.options.models.client(worker.model),
      registry,
      executor: this.options.createExecutor(registry),
      agentId: worker.id,
      system,
      toolLimits: worker.limits,
      contextTokens: () => this.options.models.contextTokens(worker.model),
      drainInterjections: () => worker.inbox.splice(0),
      terminalTools: ['report']
    })
  }

  private onWorkerEvent(worker: Worker, event: AgentEvent): void {
    if (event.type === 'tool_call') {
      worker.callNames.set(event.call.id, event.call.name)
      this.appendStep(worker.id, event.round, 'tool_call', event.call.name, JSON.stringify(event.call.arguments))
    } else if (event.type === 'tool_result') {
      const name = worker.callNames.get(event.toolUseId) ?? event.toolUseId
      this.appendStep(worker.id, event.round, 'tool_result', name, JSON.stringify(event.result))
    }
    this.emit(event)
  }

  private onReport(worker: Worker, input: ReportInput, context: ToolContext): void {
    if (worker.report) throw new ToolError('conflict', '已经交付过报告')
    worker.report = input
    if (context.untrustedSeen) this.markTainted(worker)
    this.setStatus(worker, input.status === 'blocked' ? 'blocked' : 'done')
    this.publishMessage(worker.id, 'lead', 'report', `[${input.status}] ${input.summary}`, worker.tainted)
    this.pushEvent({
      type: 'report',
      agentId: worker.id,
      role: worker.role,
      status: input.status,
      summary: input.summary,
      artifacts: input.artifacts,
      tainted: worker.tainted
    })
  }

  private onAskLead(worker: Worker, question: string, context: ToolContext): Promise<string> {
    if (context.untrustedSeen) this.markTainted(worker)
    this.publishMessage(worker.id, 'lead', 'ask', question, worker.tainted)
    this.setStatus(worker, 'waiting')
    this.pushEvent({
      type: 'ask_lead',
      agentId: worker.id,
      role: worker.role,
      question,
      tainted: worker.tainted
    })

    return new Promise<string>((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined
      const settle = (): void => {
        if (timer) clearTimeout(timer)
        worker.answer = undefined
        if (worker.status === 'waiting') this.setStatus(worker, 'running')
        // 恢复成员的超时计时（等待期间不计时）
        context.onApprovalEnd?.()
      }
      const giveUp = (error: ToolError): void => {
        if (!worker.answer) return
        settle()
        reject(error)
      }
      worker.answer = (reply) => {
        settle()
        resolve(reply)
      }
      // 等待主管回复期间暂停成员自身的超时计时，和人工审批用同一套机制
      context.onApprovalStart?.()
      timer = setTimeout(
        () => giveUp(new ToolError('timeout', '等待主管回复超时')),
        ASK_LEAD_TIMEOUT_MS
      )
      timer.unref()
      // 成员被终止：不再等主管回复
      worker.controller?.signal.addEventListener(
        'abort',
        () => giveUp(new ToolError('internal', '成员已终止', false)),
        { once: true }
      )
    })
  }

  private abortWorker(worker: Worker, reason: string): void {
    if (worker.status === 'queued') {
      const index = this.queue.indexOf(worker)
      if (index >= 0) this.queue.splice(index, 1)
    }
    worker.controller?.abort()
    this.pushEvent({ type: 'cancelled', agentId: worker.id, role: worker.role, reason })
    this.setStatus(worker, 'cancelled')
  }

  // ---------- 状态、事件与持久化 ----------

  private markTainted(worker: Worker): void {
    if (worker.tainted) return
    worker.tainted = true
    this.options.store.updateAgent(worker.id, { tainted: true })
  }

  private recordUsage(worker: Worker, result: AgentRunResult): void {
    worker.usage = { ...result.usage }
    if (result.untrustedSeen) this.markTainted(worker)
    this.options.store.updateAgent(worker.id, {
      inputTokens: worker.usage.inputTokens,
      outputTokens: worker.usage.outputTokens
    })
    this.emit({
      type: 'agent_status',
      agentId: worker.id,
      status: worker.status,
      usage: { ...worker.usage }
    })
    this.checkBudget()
  }

  private checkBudget(): void {
    const budget = this.options.totalTokenBudget
    if (!budget || this.budgetNotified) return
    let total = 0
    for (const worker of this.workers.values()) {
      total += worker.usage.inputTokens + worker.usage.outputTokens
    }
    if (total < budget) return
    this.budgetNotified = true
    this.pushEvent({
      type: 'budget',
      reason: `成员累计用量已达团队预算（${total} / ${budget} token），请尽快让成员收尾并汇总`
    })
  }

  private setStatus(worker: Worker, status: WorkerStatus): void {
    if (worker.status === status) return
    worker.status = status
    this.options.store.updateAgent(worker.id, {
      status,
      ...(isActive(status) ? {} : { endedAt: Date.now() })
    })
    this.emit({ type: 'agent_status', agentId: worker.id, status, usage: { ...worker.usage } })
  }

  private pushEvent(event: LeadEvent): void {
    // 成员内容带污染标记时，主管读到后同样不可信：沿用现有 untrustedSeen 阻止写核心记忆
    if ((event.type === 'report' || event.type === 'ask_lead') && event.tainted) this.tainted = true
    this.pending.push(event)
    this.flushWaiters(false)
  }

  /**
   * 唤醒所有等待中的 wait_for。
   * 只在确实有事件、或运行被中止时唤醒；没有事件时让它们等到超时，避免主管收到空结果多跑一轮。
   */
  private flushWaiters(aborted: boolean): void {
    if (this.waiters.size === 0) return
    if (!aborted && this.pending.length === 0) return
    const events = this.pending.splice(0)
    for (const wake of [...this.waiters]) wake(events, aborted)
  }

  private waitForEvents(
    timeoutMs: number,
    signal: AbortSignal | undefined
  ): Promise<{ events: LeadEvent[]; aborted: boolean }> {
    return new Promise((resolve) => {
      let timer: NodeJS.Timeout | undefined
      const wake = (events: LeadEvent[], aborted: boolean): void => {
        if (timer) clearTimeout(timer)
        this.waiters.delete(wake)
        signal?.removeEventListener('abort', onAbort)
        resolve({ events, aborted })
      }
      const onAbort = (): void => wake([], true)
      this.waiters.add(wake)
      signal?.addEventListener('abort', onAbort, { once: true })
      timer = setTimeout(() => wake([], false), timeoutMs)
      timer.unref()
    })
  }

  private publishMessage(
    from: string,
    to: string,
    kind: TeamMessage['kind'],
    content: string,
    tainted: boolean
  ): void {
    const message: TeamMessage = {
      id: randomUUID(),
      teamRunId: this.teamRunId,
      from,
      to,
      kind,
      content,
      tainted,
      createdAt: Date.now()
    }
    this.options.store.addMessage(message)
    this.emit({ type: 'team_message', message })
  }

  private appendStep(
    agentId: string,
    round: number,
    kind: 'tool_call' | 'tool_result',
    name: string,
    content: string
  ): void {
    this.options.store.appendStep({
      teamRunId: this.teamRunId,
      agentId,
      round,
      kind,
      name,
      content,
      createdAt: Date.now()
    })
  }
}

function isActive(status: WorkerStatus): boolean {
  return status === 'running' || status === 'waiting' || status === 'queued'
}

function taskPrompt(worker: Worker): string {
  return [
    `任务：${worker.instructions}`,
    `交付物：${worker.deliverable}`,
    '完成后调用 report 交付；卡住时调用 ask_lead。'
  ].join('\n')
}
