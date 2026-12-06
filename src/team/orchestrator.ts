import { randomUUID } from 'node:crypto'
import {
  Agent,
  MAX_PARALLEL_TOOL_CALLS,
  type AgentEvent,
  type AgentRunResult,
  type Interjection
} from '../agent/index.js'
import type { TeamMessage, TeamMessageKind } from '../agent/events.js'
import { renderPrompt } from '../prompt/loader.js'
import { ToolError } from '../tools/tool_calling/errors.js'
import type { ToolExecutor } from '../tools/tool_calling/executor.js'
import { ToolRegistry } from '../tools/tool_calling/registry.js'
import type { ToolContext, ToolDefinition } from '../tools/tool_calling/types.js'
import { Channel, LEAD_ID, LEAD_ROLE, USER_ID } from './channel.js'
import type { TeamStore } from './store.js'
import {
  ASK_LEAD_TIMEOUT_MS,
  MAX_WAIT_MS,
  WORKER_FORBIDDEN_TOOLS,
  createWorkerTools,
  grantableToolNames,
  type DelegateInput,
  type DelegateResult,
  type ReportInput,
  type WaitResult
} from './tools.js'
import type { LeadEvent, TeamProvider, WorkerStatus } from './types.js'

/** 主管默认预算：40 轮 / 120 次工具调用。 */
export const LEAD_TOOL_LIMITS = { maxRounds: 40, maxCalls: 120 }
/** 成员默认预算：沿用单 Agent 的 8 轮 / 20 次；主管可在派活时调整。 */
export const WORKER_TOOL_LIMITS = { maxRounds: 8, maxCalls: 20 }
/** 成员单次运行的墙钟上限；等待主管回复期间不计时。 */
export const WORKER_TIMEOUT_MS = 600_000
/** 团队级总 token 预算；超出后提醒主管收尾。 */
export const DEFAULT_TEAM_TOKEN_BUDGET = 2_000_000

const MAX_WORKER_ROUNDS = 40
const MAX_WORKER_CALLS = 120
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
  /** 按模型名取成员客户端，以及团队设置里的并发上限。 */
  team: TeamProvider
  /** 成员的固定系统提示（工作区、权限、可用技能），不含团队规则。 */
  workerSystem: string
  /** 团队级总 token 预算；缺省不提醒。 */
  totalTokenBudget?: number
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
  /** 成员正在 ask_lead 里等回复时的答复回调。 */
  answer: ((reply: string) => void) | undefined
  report: ReportInput | undefined
  /** 调用 id → 工具名，成员轨迹里记录工具结果时用。 */
  callNames: Map<string, string>
}

export type TeamEventSink = (event: AgentEvent) => void

/**
 * 一次团队运行的编排器：主管的一次任务对应一个实例。
 * 负责成员生命周期、并发排队、频道投递、事件分发、污染标记传递与团队预算。
 * 团队运行的数据库记录在第一次派活时才创建，没有派活的运行不留痕迹。
 */
export class TeamOrchestrator {
  private readonly workers = new Map<string, Worker>()
  private readonly queue: Worker[] = []
  private readonly channel = new Channel()
  private readonly pending: LeadEvent[] = []
  /** 主管的收件箱：用户或成员发来的频道消息，按到达顺序。 */
  private readonly leadInbox: TeamMessage[] = []
  private readonly waiters = new Set<(aborted: boolean) => void>()
  private running = 0
  private task = ''
  private teamRunId = ''
  private budgetNotified = false
  private disposed = false
  /** 成员交付过不可信内容：主管读到后同样不可信。 */
  tainted = false

  constructor(
    private readonly options: TeamOrchestratorOptions,
    private readonly emit: TeamEventSink
  ) {
    this.channel.register(LEAD_ID, LEAD_ROLE)
  }

  /** 成员可被授予的工具名。 */
  get workerToolNames(): string[] {
    return grantableToolNames(this.options.workerTools)
  }

  /** 记下这次运行的任务；团队运行记录在第一次派活时创建。 */
  begin(task: string): void {
    this.task = task
  }

  /** 主管运行结束：中止仍在运行的成员，写回团队运行状态。 */
  async finish(signal: AbortSignal): Promise<void> {
    if (this.disposed) return
    this.disposed = true

    // 主管已经作答但成员还在跑：中止它们，不在后台留下无人接收的工作
    for (const worker of this.workers.values()) {
      if (isActive(worker.status)) this.abortWorker(worker, '主管已结束本次运行')
    }
    const deadline = Date.now() + SHUTDOWN_GRACE_MS
    while (this.running > 0 && Date.now() < deadline && !signal.aborted) {
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    this.flushWaiters(true)
    if (this.teamRunId) {
      this.options.store.endRun(this.teamRunId, signal.aborted ? 'aborted' : 'done', Date.now())
    }
  }

  // ---------- 主管工具的实现 ----------

  delegate(input: DelegateInput, context: ToolContext): DelegateResult {
    if (this.disposed) throw new ToolError('forbidden', '本次团队运行已结束，不能再派活')
    const maxWorkers = this.options.team.maxWorkersPerTask()
    if (this.workers.size >= maxWorkers) {
      throw new ToolError('limit_exceeded', `本次任务最多派 ${maxWorkers} 个成员`)
    }

    const model = input.model.trim()
    try {
      // 确认模型名可解析；真正的客户端在成员启动时按模型名取
      this.options.team.client(model)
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

    this.ensureRun(context.conversationId)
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
      answer: undefined,
      report: undefined,
      callNames: new Map()
    }
    this.workers.set(worker.id, worker)
    this.channel.register(worker.id, worker.role)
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
    // 派活的内容已经在成员的任务说明里，频道里只留记录
    this.publish({ from: LEAD_ID, to: [worker.id], kind: 'task', content: worker.instructions, tainted: context.untrustedSeen, recordOnly: true })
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
    if (active === 0 && queued === 0 && this.pending.length === 0 && this.leadInbox.length === 0) {
      return { events: [], active, queued, note: '没有成员在运行' }
    }

    const collected: LeadEvent[] = this.pending.splice(0)
    if (collected.length === 0 && this.leadInbox.length === 0) {
      // 等待期间暂停主管的超时计时，和人工审批用同一套机制
      context.onApprovalStart?.()
      try {
        const waited = await this.waitForEvents(Math.min(timeoutMs, MAX_WAIT_MS), context.signal)
        if (waited.aborted) throw new ToolError('internal', '等待已被取消', false)
      } finally {
        context.onApprovalEnd?.()
      }
      // 等待期间新到的事件（成员交付、求助、失败等）现在取走
      collected.push(...this.pending.splice(0))
    }
    // 频道消息只从收件箱取一次：wait_for 取走的不会在下一轮再出现
    collected.push(...this.takeLeadInbox())

    // 成员交付过不可信内容：主管读到后本轮不能写核心记忆
    if (this.tainted) context.untrustedSeen = true
    return { events: collected, active: this.activeCount(), queued: this.queue.length }
  }

  /** 主管发消息：to 填成员 id 是私聊或答复 ask_lead；to 填 all 是发给所有成员。 */
  sendMessage(to: string, content: string): { delivered: true; replied_to_ask: boolean } {
    const target = to.trim()
    if (target.toLowerCase() === 'all') {
      this.publish({ from: LEAD_ID, to: 'all', kind: 'chat', content, tainted: this.tainted })
      return { delivered: true, replied_to_ask: false }
    }
    const id = this.channel.resolve(target)
    const worker = id ? this.workers.get(id) : undefined
    if (!id || !worker) {
      throw new ToolError('not_found', `成员不存在：${to}；可用成员：${this.workerRoles().join('、') || '无'}，或填 all`)
    }
    // 已结束的成员收件箱没人读，消息不该投进去
    if (worker.status !== 'running' && worker.status !== 'waiting') {
      throw new ToolError('conflict', `成员 ${worker.role} 当前不在运行（${worker.status}），消息未送达`)
    }
    const answering = worker.answer
    // ask_lead 的答复由回调直接返回给成员，频道里只留记录
    this.publish({
      from: LEAD_ID, to: [worker.id], kind: 'chat', content, tainted: this.tainted,
      ...(answering ? { recordOnly: true } : {})
    })
    if (answering) {
      worker.answer = undefined
      this.setStatus(worker, 'running')
      answering(content)
      return { delivered: true, replied_to_ask: true }
    }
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

  /**
   * 用户在运行中发消息到频道：@ 到的成员直接收到并抄送主管，没有 @ 的发给所有人。
   * 主管在 wait_for 的事件里看到它；主管没在等时，下一轮请求前看到。
   */
  postUserMessage(content: string): { message: TeamMessage; roles: string[] } {
    if (this.disposed) throw new ToolError('forbidden', '本次团队运行已结束')
    const text = content.trim()
    if (!text) throw new ToolError('invalid_args', '消息不能为空')
    if (this.workers.size === 0) throw new ToolError('conflict', '当前没有成员在运行，消息未发送')

    const delivery = this.publish({
      from: USER_ID, kind: 'chat', content: text, tainted: false,
      mentions: this.channel.mentions(text)
    })
    this.deliverToLead(delivery.message)
    return { message: delivery.message, roles: delivery.recipients.map((id) => this.channel.roleOf(id)) }
  }

  /** 用户看到的频道消息（私聊也可见）。 */
  messages(): TeamMessage[] {
    return this.teamRunId ? this.options.store.listMessages(this.teamRunId) : []
  }

  /**
   * 主管每轮请求前读取收件箱：用户在 wait_for 之后发的消息、或成员在主管没在等时发来的消息。
   * 已经作为 wait_for 事件返回过的消息不会重复出现。
   */
  drainLeadInbox(): Interjection[] {
    return this.leadInbox.splice(0).map((message) => ({
      from: this.channel.label(message, LEAD_ID),
      text: message.content,
      ...(message.from === USER_ID ? { trusted: true } : {}),
      ...(message.tainted ? { tainted: true } : {})
    }))
  }

  /** 仍在运行或排队的成员，供界面给 @ 提供候选。 */
  workerRoles(): string[] {
    return [...this.workers.values()].filter((worker) => isActive(worker.status)).map((worker) => worker.role)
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

  private ensureRun(conversationId: string): void {
    if (this.teamRunId) return
    this.teamRunId = randomUUID()
    this.options.store.startRun({
      id: this.teamRunId,
      conversationId,
      task: this.task.slice(0, MAX_TASK_CHARS),
      status: 'running',
      createdAt: Date.now(),
      endedAt: null
    })
  }

  private pump(signal: AbortSignal | undefined): void {
    const limit = this.options.team.maxConcurrentWorkers()
    while (!this.disposed && this.running < limit && this.queue.length > 0) {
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
      // 被主管终止或用户停止：abortWorker / finish 已记录状态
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
      // 兜底：无论怎么退出，都不让成员停在运行中
      if (isActive(worker.status)) this.setStatus(worker, 'cancelled')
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
        askLead: (question, context) => this.onAskLead(worker, question, context),
        sendMessage: (to, content, context) => this.onWorkerMessage(worker, to, content, context)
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
      llm: this.options.team.client(worker.model),
      registry,
      executor: this.options.createExecutor(registry),
      agentId: worker.id,
      system,
      toolLimits: worker.limits,
      contextTokens: () => this.options.team.contextTokens(worker.model),
      drainInterjections: () => this.drainWorkerInbox(worker),
      terminalTools: ['report']
    })
  }

  /** 成员读取收件箱：转换成带来源标注的插入消息。 */
  private drainWorkerInbox(worker: Worker): Interjection[] {
    const member = this.channel.get(worker.id)
    const messages = member?.inbox.splice(0) ?? []
    return messages.map((message) => ({
      from: this.channel.label(message, worker.id),
      text: message.content,
      // 用户和主管的消息是直接指示；其它成员的消息按不可信输入处理
      ...(message.from === USER_ID || message.from === LEAD_ID ? { trusted: true } : {}),
      ...(message.tainted ? { tainted: true } : {})
    }))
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
    // 交付的内容主管在 wait_for 事件里收到，频道里只留记录
    this.publish({
      from: worker.id, to: [LEAD_ID], kind: 'report', tainted: worker.tainted,
      content: `[${input.status}] ${input.summary}`, recordOnly: true
    })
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
    // 求助内容主管在 wait_for 事件里收到，频道里只留记录
    this.publish({
      from: worker.id, to: [LEAD_ID], kind: 'ask', content: question,
      tainted: worker.tainted, recordOnly: true
    })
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

  /**
   * 成员的 send_message。
   * 广播或被用户 @ 时才允许在频道回复，每条消息最多一次，pass 不进入频道；
   * 私聊 lead 或其它成员没有这个限制。发给主管的消息进主管收件箱。
   */
  private onWorkerMessage(
    worker: Worker,
    to: string | undefined,
    content: string,
    context: ToolContext
  ): { delivered: boolean; passed?: boolean; to?: string } {
    if (context.untrustedSeen) this.markTainted(worker)
    const target = to?.trim()
    const tainted = worker.tainted
    const broadcast = !target || target.toLowerCase() === 'all'

    if (!broadcast) {
      const id = this.channel.resolve(target)
      if (!id || id === worker.id) {
        throw new ToolError('not_found', `找不到接收方：${target}；可填 lead、all 或其它成员的角色名`)
      }
      const delivery = this.publish({ from: worker.id, to: [id], kind: 'chat', content, tainted })
      // 成员之间的私聊只留记录：主管和用户可以查看，但不该为此打断
      if (id === LEAD_ID) this.deliverToLead(delivery.message)
      return { delivered: true, to: id }
    }

    const reply = this.channel.reply(worker.id, content)
    if (!reply) {
      throw new ToolError('conflict', '现在没有需要你回应的频道消息；私聊请把 to 填成 lead 或成员角色名')
    }
    if (reply.passed) return { delivered: true, passed: true }
    const delivery = this.publish({ from: worker.id, to: 'all', kind: 'chat', content, tainted, replyTo: reply.replyTo })
    this.deliverToLead(delivery.message)
    return { delivered: true, to: 'all' }
  }

  /** 发给主管的消息（用户的频道消息、私聊主管、在频道回复所有人）进主管收件箱，并唤醒正在等待的主管。 */
  private deliverToLead(message: TeamMessage): void {
    this.leadInbox.push(message)
    this.flushWaiters(false)
  }

  /** 取走主管收件箱里的消息，转成 wait_for 的事件；带污染标记的成员消息会让主管本轮不能写核心记忆。 */
  private takeLeadInbox(): LeadEvent[] {
    return this.leadInbox.splice(0).map((message): LeadEvent => {
      const roles = message.to === 'all' ? [] : message.to.map((id) => this.channel.roleOf(id))
      if (message.from === USER_ID) {
        return { type: 'user_message', content: message.content, to: message.to, roles }
      }
      if (message.tainted) this.tainted = true
      return {
        type: 'worker_message',
        agentId: message.from,
        role: this.channel.roleOf(message.from),
        content: message.content,
        to: message.to,
        roles,
        tainted: message.tainted
      }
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
    const fromWorker = event.type === 'report' || event.type === 'ask_lead'
    if (fromWorker && event.tainted) this.tainted = true
    this.pending.push(event)
    this.flushWaiters(false)
  }

  /**
   * 唤醒所有等待中的 wait_for，由它自己再去取事件和收件箱。
   * 只在确实有新内容、或运行被中止时唤醒；否则让它们等到超时，避免主管收到空结果多跑一轮。
   */
  private flushWaiters(aborted: boolean): void {
    if (this.waiters.size === 0) return
    if (!aborted && this.pending.length === 0 && this.leadInbox.length === 0) return
    for (const wake of [...this.waiters]) wake(aborted)
  }

  private waitForEvents(
    timeoutMs: number,
    signal: AbortSignal | undefined
  ): Promise<{ aborted: boolean }> {
    return new Promise((resolve) => {
      let timer: NodeJS.Timeout | undefined
      const settle = (aborted: boolean): void => {
        if (timer) clearTimeout(timer)
        this.waiters.delete(wake)
        signal?.removeEventListener('abort', onAbort)
        resolve({ aborted })
      }
      const wake = (aborted: boolean): void => settle(aborted)
      const onAbort = (): void => settle(true)
      this.waiters.add(wake)
      signal?.addEventListener('abort', onAbort, { once: true })
      timer = setTimeout(() => settle(false), timeoutMs)
      timer.unref()
    })
  }

  /** 投递一条频道消息：写库、抛事件、投递给接收方。 */
  private publish(input: {
    from: string
    kind: TeamMessageKind
    content: string
    tainted: boolean
    to?: 'all' | string[]
    mentions?: string[]
    replyTo?: string
    recordOnly?: boolean
  }): { message: TeamMessage; recipients: string[] } {
    const delivery = this.channel.deliver(input, this.teamRunId)
    this.options.store.addMessage(delivery.message)
    this.emit({ type: 'team_message', message: delivery.message })
    // 用户的消息由 postUserMessage 作为 user_message 事件交给主管；主管自己发的消息不进自己的收件箱
    return { message: delivery.message, recipients: delivery.recipients }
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
