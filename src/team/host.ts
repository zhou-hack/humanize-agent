import type { AgentEvent, TeamMessage } from '../agent/events.js'
import { ToolError } from '../tools/tool_calling/errors.js'
import { ToolExecutor } from '../tools/tool_calling/executor.js'
import type { ToolDefinition } from '../tools/tool_calling/types.js'
import type { WriteLock } from '../tools/tool_calling/write_lock.js'
import { renderPrompt } from '../prompt/loader.js'
import { describeModels, describeRecords } from './guide.js'
import { DEFAULT_TEAM_TOKEN_BUDGET, DEFAULT_TEAM_WALL_CLOCK_MS, TeamOrchestrator } from './orchestrator.js'
import type { TeamRunReplay, TeamStore } from './store.js'
import { createLeadTools, grantableToolNames } from './tools.js'
import type { TeamProvider } from './types.js'

export interface TeamHostOptions {
  store: TeamStore
  /** 成员可用的工具定义（不含团队工具）。 */
  workerTools: ToolDefinition[]
  /** 主管与所有成员共用同一把写锁，写操作全局串行。 */
  writeLock: WriteLock
  team: TeamProvider
  /** 成员的固定系统提示（工作区、权限、可用技能），不含团队规则。 */
  workerSystem: string
  totalTokenBudget?: number
  totalWallClockMs?: number
}

export interface TeamRunHandle {
  /** 主管运行结束后调用：中止仍在运行的成员，并写回团队运行状态。 */
  finish(signal?: AbortSignal): Promise<void>
}

export interface TeamChannelState {
  /** 是否处于多 Agent 模式。 */
  active: boolean
  /** 仍在运行或排队的成员角色名，可供 @。 */
  roles: string[]
  /** 本次团队运行的频道消息（私聊也可见）。 */
  messages: TeamMessage[]
}

/**
 * 团队能力在会话里的入口：主管工具注册一次，每次主管运行开启一个新的编排器。
 * 没有派活的运行不产生任何团队记录。
 */
export class TeamHost {
  private current: TeamOrchestrator | null = null
  /** 刚结束的那次运行，任务结束后界面仍可查看它的频道消息。 */
  private last: TeamOrchestrator | null = null

  constructor(private readonly options: TeamHostOptions) {}

  /** 主管每轮请求前读取频道收件箱的钩子；没有进行中的运行时返回空。 */
  drainLeadInbox = (): ReturnType<TeamOrchestrator['drainLeadInbox']> => this.current?.drainLeadInbox() ?? []

  /** 用户在运行中发消息到频道；没有进行中的运行或没有成员时抛出 ToolError。 */
  postUserMessage(content: string): { message: TeamMessage; roles: string[] } {
    const team = this.current
    if (!team) throw new ToolError('conflict', '当前没有正在执行的团队任务')
    return team.postUserMessage(content)
  }

  /** 频道状态：当前成员与消息，供界面展示与 @ 候选；任务结束后仍可查看那次运行的消息。 */
  channel(): TeamChannelState {
    const team = this.current ?? this.last
    if (!team) return { active: false, roles: [], messages: [] }
    return {
      active: this.current !== null,
      roles: this.current ? team.workerRoles() : [],
      messages: team.messages()
    }
  }

  /**
   * 主管的团队提示：可用模型（档位、擅长、单价）与履历汇总。
   * 每次运行现取，设置里改了档案或新写了评价，下一次任务就能用上。
   */
  leadGuide(): string {
    const provider = this.options.team
    return renderPrompt('init/team-lead', {
      models: describeModels(provider.modelInfos(), provider.models()),
      records: describeRecords(this.options.store.modelRecords())
    })
  }

  /** 一个会话下的团队运行回放（成员、轨迹、评价、频道消息），供只读回看。 */
  replay(conversationId: string): TeamRunReplay[] {
    return this.options.store.replayForConversation(conversationId)
  }

  /** 注册到主管工具表的团队工具；没有进行中的运行时给出明确错误。 */
  leadTools(): ToolDefinition[] {
    const require = (): TeamOrchestrator => {
      const team = this.current
      if (!team) throw new ToolError('forbidden', '当前没有进行中的任务，不能使用团队工具')
      return team
    }
    return createLeadTools({
      delegate: (input, context) => require().delegate(input, context),
      waitFor: (timeoutMs, context) => require().waitFor(timeoutMs, context),
      sendMessage: (to, content) => require().sendMessage(to, content),
      cancel: (agentId, reason) => require().cancel(agentId, reason),
      inspect: (agentId, steps, context) => require().inspect(agentId, steps, context),
      intervene: (input, context) => require().intervene(input, context),
      review: (input, context) => require().review(input, context),
      requestReview: (input, context) => require().requestReview(input, context)
    }, grantableToolNames(this.options.workerTools))
  }

  /** 为一次主管运行开启团队运行；成员事件与主管事件走同一个回调。 */
  begin(task: string, emit: (event: AgentEvent) => void): TeamRunHandle {
    if (this.current) throw new Error('已有进行中的团队运行')
    const team = new TeamOrchestrator({
      store: this.options.store,
      workerTools: this.options.workerTools,
      createExecutor: (registry) => new ToolExecutor(registry, { writeLock: this.options.writeLock }),
      team: this.options.team,
      workerSystem: this.options.workerSystem,
      totalTokenBudget: this.options.totalTokenBudget ?? DEFAULT_TEAM_TOKEN_BUDGET,
      totalWallClockMs: this.options.totalWallClockMs ?? DEFAULT_TEAM_WALL_CLOCK_MS
    }, emit)
    team.begin(task)
    this.current = team
    return {
      finish: async (signal) => {
        try {
          await team.finish(signal ?? new AbortController().signal)
        } finally {
          if (this.current === team) {
            this.current = null
            this.last = team
          }
        }
      }
    }
  }
}
