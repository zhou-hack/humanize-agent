import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { LifeMemory } from '../agent/life.js'
import {
  Agent,
  MAX_PARALLEL_TOOL_CALLS,
  MAX_TOOL_CALLS,
  MAX_TOOL_ROUNDS,
  type AgentRunOptions,
  type AgentRunResult
} from '../agent/index.js'
import type { LlmClient } from '../llm/types.js'
import { phoneArchiveTool } from '../relay/phone_archive.js'
import { campusTool } from '../relay/campus.js'
import { renderPrompt } from '../prompt/loader.js'
import { createMemoryTools, type MemoryService } from '../memory/index.js'
import { TeamHost, type TeamChannelState } from '../team/host.js'
import { LEAD_TOOL_LIMITS } from '../team/orchestrator.js'
import { TeamStore, type TeamRunReplay } from '../team/store.js'
import type { TeamProvider } from '../team/types.js'
import { loadBuiltin, type LoadedBuiltin } from '../tools/index.js'
import {
  createAskUserTools,
  createWebFetchTools,
  createWebSearchTools,
  createWorkspaceManager,
  ToolExecutor,
  ToolRegistry,
  WriteLock,
  type AskUserHandler,
  type CommandApprovalHandler,
  type CommandJudge,
  type WorkspaceManager,
  type WorkspaceSnapshot
} from '../tools/tool_calling/index.js'

export type CliPermission = 'workspace' | 'approval'

export interface CliSnapshot {
  workspace: WorkspaceSnapshot
  permission: CliPermission
  /** 是否处于多 Agent 模式；只有进入后主管才有团队工具。 */
  teamMode: boolean
  /** 会话是否具备团队能力（提供了按模型名取成员客户端的 team）。 */
  teamAvailable: boolean
}

export interface CliSessionOptions {
  memory: MemoryService
  llm: LlmClient
  requestApproval: CommandApprovalHandler
  /** 提供后注册 ask_user 工具，让模型可以向用户提问。 */
  askUser?: AskUserHandler
  lifeOffers?: boolean
  /** 返回模型上下文窗口（token），用量达 95% 时自动压缩较早的对话。 */
  contextTokens?: () => number | undefined
  system?: string
  defaultDirectory?: string
  builtin?: LoadedBuiltin
  tavilyApiKey?: string
  /** 每次搜索时读取 Tavily Key，网页设置保存后立即生效；优先于 tavilyApiKey。 */
  getTavilyKey?: () => string | undefined
  /** 每次搜索时读取 web_search 使用的 HTTP 代理；缺省读环境变量 WEB_SEARCH_PROXY。 */
  getSearchProxy?: () => string | undefined
  /** workspace 模式下白名单外命令的自动安全审核器。 */
  commandJudge?: CommandJudge
  onBuiltinWarning?: (message: string) => void
  /**
   * 提供后会话具备团队能力；仍需进入多 Agent 模式（`setTeamMode(true)`），
   * 主管才会拿到团队工具。不提供时始终是单 Agent。
   */
  team?: TeamProvider
}

export function getDefaultWorkspaceDirectory(
  platform: NodeJS.Platform = process.platform,
  home = homedir()
): string {
  return platform === 'win32'
    ? join(home, 'Documents', 'humanize-agent-work')
    : join(home, 'humanize-agent-work')
}

export async function createCliSession(options: CliSessionOptions): Promise<CliSession> {
  const builtin = options.builtin ?? await loadBuiltin({ onWarning: options.onBuiltinWarning })
  try {
    const defaultDirectory = options.defaultDirectory ?? getDefaultWorkspaceDirectory()
    await mkdir(defaultDirectory, { recursive: true })
    const workspace = await createWorkspaceManager({ defaultDirectory })
    // 默认单 Agent；多 Agent 模式要显式进入
    const built = await buildAgent(workspace, 'workspace', options, builtin, false)
    return new CliSession(defaultDirectory, workspace, 'workspace', built, options, builtin)
  } catch (error) {
    await builtin.close()
    throw error
  }
}

export class CliSession {
  private operationQueue: Promise<void> = Promise.resolve()
  private closePromise: Promise<void> | undefined
  private pendingPermissionNotice: string | undefined
  private closed = false
  private teamMode = false
  private historyStore: TeamStore | undefined

  constructor(
    private readonly defaultDirectory: string,
    private workspace: WorkspaceManager,
    private permission: CliPermission,
    private built: BuiltAgent,
    private readonly options: CliSessionOptions,
    private readonly builtin: LoadedBuiltin
  ) {}

  /** 其他入口只获得工作区模式工具，不继承网页的审批权限。 */
  workspaceAccess() {
    return this.built.access
  }

  resetContext(): void {
    this.built.agent.resetContext()
  }

  snapshot(): CliSnapshot {
    return {
      workspace: this.workspace.getSnapshot(),
      permission: this.permission,
      teamMode: this.teamMode,
      teamAvailable: Boolean(this.options.team)
    }
  }

  run(options: AgentRunOptions): Promise<AgentRunResult> {
    return this.serialize(() => {
      if (options.life) return this.built.agent.run(options)
      const notice = this.pendingPermissionNotice
      this.pendingPermissionNotice = undefined
      const text = notice ? `${notice}\n\n${options.text}` : options.text
      if (!this.built.team) return this.built.agent.run({ ...options, text })

      // 成员事件与主管事件走同一个回调；主管结束后中止仍在运行的成员
      const onEvent = (event: Parameters<NonNullable<AgentRunOptions['onEvent']>>[0]): void => {
        options.onEvent?.(event)
      }
      const team = this.built.team.begin(text, onEvent)
      return this.built.agent.run({ ...options, text, onEvent }).finally(() => team.finish(options.signal))
    })
  }

  cd(directory: string): Promise<CliSnapshot> {
    return this.serialize(async () => {
      if (!directory.trim()) throw new Error('工作区路径不能为空')
      const target = resolve(this.workspace.getSnapshot().current_directory, directory)
      const candidate = await createWorkspaceManager({ defaultDirectory: this.defaultDirectory })
      await candidate.selectDirectory(target)
      const built = await buildAgent(candidate, this.permission, this.options, this.builtin, this.teamMode)
      this.workspace = candidate
      this.built = built
      return this.snapshot()
    })
  }

  setPermission(mode?: string): Promise<CliSnapshot> {
    return this.serialize(async () => {
      const next = mode ?? (this.permission === 'workspace' ? 'approval' : 'workspace')
      if (next !== 'workspace' && next !== 'approval') {
        throw new Error('仅支持 workspace、approval；open 暂未开放')
      }

      const previous = this.permission
      const candidate = await createWorkspaceManager({ defaultDirectory: this.defaultDirectory })
      await candidate.selectDirectory(this.workspace.getSnapshot().current_directory)
      const built = await buildAgent(candidate, next, this.options, this.builtin, this.teamMode)
      this.workspace = candidate
      this.permission = next
      this.built = built
      if (previous !== next) {
        this.pendingPermissionNotice = renderPrompt('session/permission-notice', { previous, next })
      }
      return this.snapshot()
    })
  }

  /**
   * 用户在运行中发消息到频道（多 Agent 模式）：@ 成员即投递给它并抄送主管，不 @ 发给所有人。
   * 不走会话的串行队列：任务运行期间队列被占着，消息要等任务结束才发出去就失去了插话的意义。
   */
  postTeamMessage(content: string): { roles: string[] } {
    if (!this.built.team || !this.teamMode) throw new Error('当前不在多 Agent 模式')
    const { roles } = this.built.team.postUserMessage(content)
    return { roles }
  }

  /** 频道状态：当前成员与消息，供界面展示与 @ 候选。 */
  teamChannel(): TeamChannelState {
    if (!this.built.team || !this.teamMode) return { active: false, roles: [], messages: [] }
    return this.built.team.channel()
  }

  /** 一个会话下的团队运行回放：成员、轨迹、评价与频道消息。与当前是否在多 Agent 模式无关。 */
  teamHistory(conversationId: string): TeamRunReplay[] {
    this.historyStore ??= new TeamStore(this.options.memory.store)
    return this.historyStore.replayForConversation(conversationId)
  }

  /** 进入或退出多 Agent 模式；不带参数时在两者间切换。切换会重建主管的 Agent，对话历史保留。 */
  setTeamMode(enabled?: boolean): Promise<CliSnapshot> {
    return this.serialize(async () => {
      const next = enabled ?? !this.teamMode
      if (next === this.teamMode) return this.snapshot()
      if (next && !this.options.team) {
        throw new Error('当前会话没有可用的成员模型，无法进入多 Agent 模式')
      }

      const candidate = await createWorkspaceManager({ defaultDirectory: this.defaultDirectory })
      await candidate.selectDirectory(this.workspace.getSnapshot().current_directory)
      const built = await buildAgent(candidate, this.permission, this.options, this.builtin, next)
      this.workspace = candidate
      this.teamMode = next
      this.built = built
      return this.snapshot()
    })
  }

  close(): Promise<void> {
    this.closePromise ??= this.serialize(async () => {
      this.closed = true
      await this.builtin.close()
    })
    return this.closePromise
  }

  private serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.operationQueue.then(() => {
      if (this.closed) throw new Error('CLI 会话已关闭')
      return operation()
    })
    this.operationQueue = result.then(() => undefined, () => undefined)
    return result
  }
}

interface BuiltAgent {
  access: {
    directory: string
    tools: Awaited<ReturnType<WorkspaceManager['createTools']>>
    system: string
    writeLock: WriteLock
  }
  agent: Agent
  team: TeamHost | undefined
}

async function buildAgent(
  workspace: WorkspaceManager,
  permission: CliPermission,
  options: CliSessionOptions,
  builtin: LoadedBuiltin,
  teamMode: boolean
): Promise<BuiltAgent> {
  const builtinTools = permission === 'workspace'
    ? builtin.tools.filter((tool) => tool.effect === 'read')
    : builtin.tools
  const workspaceTools = await workspace.createTools({ mode: 'workspace', commandJudge: options.commandJudge })
  const sessionTools = permission === 'workspace' ? workspaceTools : await workspace.createTools({
    mode: 'approval',
    requestApproval: options.requestApproval,
    commandJudge: options.commandJudge
  })
  // 成员从同一组工具里按名字挑子集：权限、审批与命令审核都与会话一致
  const baseTools = [
    ...sessionTools,
    campusTool(),
    phoneArchiveTool(),
    ...(options.memory.growth ? [options.memory.growth.tool()] : []),
    ...createMemoryTools({ store: options.memory.store, core: options.memory.core }),
    ...(options.askUser ? createAskUserTools({ requestAnswer: options.askUser }) : []),
    // 始终注册：没有 Tavily Key（或 Tavily 不可用）时回退到 Bing
    ...createWebSearchTools({
      getApiKey: () => options.getTavilyKey?.() ?? options.tavilyApiKey ?? process.env.TAVILY_API_KEY,
      getProxy: () => options.getSearchProxy?.() ?? process.env.WEB_SEARCH_PROXY
    }),
    // 读取搜索结果里的具体网页正文，与 web_search 共用代理
    ...createWebFetchTools({
      getProxy: () => options.getSearchProxy?.() ?? process.env.WEB_SEARCH_PROXY
    }),
    ...builtinTools
  ]
  const registry = new ToolRegistry(baseTools)
  const life = options.lifeOffers && options.memory.growth && !teamMode
    ? new LifeMemory(options.memory.store, options.memory.core) : undefined
  if (life) registry.register(life.tool())
  const writeLock = new WriteLock()
  const currentDirectory = workspace.getSnapshot().current_directory
  const workspaceContext = renderPrompt('init/workspace', {
    currentDirectory,
    permissionContext: renderPrompt(options.commandJudge ? 'init/permission-workspace-judge' : 'init/permission-workspace')
  })
  const sessionContext = permission === 'workspace' ? workspaceContext : renderPrompt('init/workspace', {
    currentDirectory,
    permissionContext: renderPrompt(options.commandJudge ? 'init/permission-approval-judge' : 'init/permission-approval')
  })
  // 只有进入多 Agent 模式后，主管才有团队工具、团队提示和主管预算
  const teamProvider = teamMode ? options.team : undefined
  const leadLimits = teamProvider ? LEAD_TOOL_LIMITS : { maxRounds: MAX_TOOL_ROUNDS, maxCalls: MAX_TOOL_CALLS }
  const toolUseGuide = renderPrompt('init/tool-guide', {
    maxToolRounds: leadLimits.maxRounds,
    maxToolCalls: leadLimits.maxCalls,
    maxParallel: MAX_PARALLEL_TOOL_CALLS
  })
  const requirementGuide = renderPrompt(
    options.askUser ? 'init/requirement-breakdown-ask' : 'init/requirement-breakdown'
  )
  const answerGuide = renderPrompt('init/answer-guide')
  const system = [
    options.system, builtin.system, toolUseGuide, answerGuide, requirementGuide, sessionContext
  ]
    .filter((part): part is string => Boolean(part?.trim()))
    .join('\n')
  let team: TeamHost | undefined
  if (teamProvider) {
    team = new TeamHost({
      store: new TeamStore(options.memory.store),
      workerTools: baseTools,
      writeLock,
      team: teamProvider,
      workerSystem: [builtin.system, sessionContext]
        .filter((part): part is string => Boolean(part?.trim()))
        .join('\n')
    })
    for (const tool of team.leadTools()) registry.register(tool)
  }
  // 可用模型与履历每次运行现取：设置里新增或删除档案、新写了评价后，下一次任务就能用上
  const teamGuide = team ? (): string => (team as TeamHost).leadGuide() : undefined

  const agent = new Agent({
    life,
    memory: options.memory,
    llm: options.llm,
    registry,
    executor: new ToolExecutor(registry, { writeLock }),
    agentId: 'lead',
    ...(teamProvider ? { toolLimits: LEAD_TOOL_LIMITS } : {}),
    ...(teamGuide ? { dynamicSystem: teamGuide } : {}),
    ...(team ? { drainBeforeTurn: team.drainLeadInbox } : {}),
    ...(options.contextTokens ? { contextTokens: options.contextTokens } : {}),
    system
  })
  return {
    agent, team,
    access: { directory: currentDirectory, tools: workspaceTools, system: workspaceContext, writeLock }
  }
}
