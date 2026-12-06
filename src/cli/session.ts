import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  Agent,
  MAX_PARALLEL_TOOL_CALLS,
  MAX_TOOL_CALLS,
  MAX_TOOL_ROUNDS,
  type AgentRunOptions,
  type AgentRunResult
} from '../agent/index.js'
import type { LlmClient } from '../llm/types.js'
import { renderPrompt } from '../prompt/loader.js'
import { createMemoryTools, type MemoryService } from '../memory/index.js'
import { TeamHost } from '../team/host.js'
import { LEAD_TOOL_LIMITS } from '../team/orchestrator.js'
import { TeamStore } from '../team/store.js'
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
}

export interface CliSessionOptions {
  memory: MemoryService
  llm: LlmClient
  requestApproval: CommandApprovalHandler
  /** 提供后注册 ask_user 工具，让模型可以向用户提问。 */
  askUser?: AskUserHandler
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
   * 提供后启用团队模式：主管可以按模型名把任务派给成员。
   * 不提供时行为与单 Agent 完全一致。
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
    const { agent, team } = await buildAgent(workspace, 'workspace', options, builtin)
    return new CliSession(defaultDirectory, workspace, 'workspace', agent, team, options, builtin)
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

  constructor(
    private readonly defaultDirectory: string,
    private workspace: WorkspaceManager,
    private permission: CliPermission,
    private agent: Agent,
    private team: TeamHost | undefined,
    private readonly options: CliSessionOptions,
    private readonly builtin: LoadedBuiltin
  ) {}

  resetContext(): void {
    this.agent.resetContext()
  }

  snapshot(): CliSnapshot {
    return { workspace: this.workspace.getSnapshot(), permission: this.permission }
  }

  run(options: AgentRunOptions): Promise<AgentRunResult> {
    return this.serialize(() => {
      const notice = this.pendingPermissionNotice
      this.pendingPermissionNotice = undefined
      const text = notice ? `${notice}\n\n${options.text}` : options.text
      if (!this.team) return this.agent.run({ ...options, text })

      // 成员事件与主管事件走同一个回调；主管结束后中止仍在运行的成员
      const onEvent = (event: Parameters<NonNullable<AgentRunOptions['onEvent']>>[0]): void => {
        options.onEvent?.(event)
      }
      const team = this.team.begin(text, onEvent)
      return this.agent.run({ ...options, text, onEvent }).finally(() => team.finish(options.signal))
    })
  }

  cd(directory: string): Promise<CliSnapshot> {
    return this.serialize(async () => {
      if (!directory.trim()) throw new Error('工作区路径不能为空')
      const target = resolve(this.workspace.getSnapshot().current_directory, directory)
      const candidate = await createWorkspaceManager({ defaultDirectory: this.defaultDirectory })
      await candidate.selectDirectory(target)
      const { agent, team } = await buildAgent(candidate, this.permission, this.options, this.builtin)
      this.workspace = candidate
      this.agent = agent
      this.team = team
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
      const { agent, team } = await buildAgent(candidate, next, this.options, this.builtin)
      this.workspace = candidate
      this.permission = next
      this.agent = agent
      this.team = team
      if (previous !== next) {
        this.pendingPermissionNotice = renderPrompt('session/permission-notice', { previous, next })
      }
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
  agent: Agent
  team: TeamHost | undefined
}

async function buildAgent(
  workspace: WorkspaceManager,
  permission: CliPermission,
  options: CliSessionOptions,
  builtin: LoadedBuiltin
): Promise<BuiltAgent> {
  const builtinTools = permission === 'workspace'
    ? builtin.tools.filter((tool) => tool.effect === 'read')
    : builtin.tools
  // 成员从同一组工具里按名字挑子集：权限、审批与命令审核都与会话一致
  const baseTools = [
    ...await workspace.createTools({
      mode: permission,
      requestApproval: options.requestApproval,
      commandJudge: options.commandJudge
    }),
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
  const writeLock = new WriteLock()
  const currentDirectory = workspace.getSnapshot().current_directory
  const permissionContext = permission === 'workspace'
    ? options.commandJudge
      ? renderPrompt('init/permission-workspace-judge')
      : renderPrompt('init/permission-workspace')
    : options.commandJudge
      ? renderPrompt('init/permission-approval-judge')
      : renderPrompt('init/permission-approval')
  const workspaceContext = renderPrompt('init/workspace', { currentDirectory, permissionContext })
  const teamProvider = options.team
  // 团队模式下主管要留出轮数派活、等待与核对，预算按主管的 40 轮 / 120 次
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
    options.system, builtin.system, toolUseGuide, answerGuide, requirementGuide, workspaceContext
  ]
    .filter((part): part is string => Boolean(part?.trim()))
    .join('\n')
  // 成员模型列表每次运行现取：设置里新增或删除档案后，下一次任务就能用上
  const teamGuide = teamProvider
    ? (): string => renderPrompt('init/team-lead', { models: teamProvider.models().join('、') || '（无）' })
    : undefined

  let team: TeamHost | undefined
  if (teamProvider) {
    team = new TeamHost({
      store: new TeamStore(options.memory.store),
      workerTools: baseTools,
      writeLock,
      team: teamProvider,
      workerSystem: [builtin.system, workspaceContext]
        .filter((part): part is string => Boolean(part?.trim()))
        .join('\n')
    })
    for (const tool of team.leadTools()) registry.register(tool)
  }

  const agent = new Agent({
    memory: options.memory,
    llm: options.llm,
    registry,
    executor: new ToolExecutor(registry, { writeLock }),
    agentId: 'lead',
    ...(teamProvider ? { toolLimits: LEAD_TOOL_LIMITS } : {}),
    ...(teamGuide ? { dynamicSystem: teamGuide } : {}),
    ...(options.contextTokens ? { contextTokens: options.contextTokens } : {}),
    system
  })
  return { agent, team }
}
