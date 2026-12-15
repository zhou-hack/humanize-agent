import { ToolError } from '../../tools/tool_calling/errors.js'
import { randomUUID } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, readdir, realpath, stat } from 'node:fs/promises'
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse
} from 'node:http'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AgentEvent, AgentRunOptions } from '../../agent/index.js'
import { lifeHistory } from '../../agent/life.js'
import { assertNonSensitivePath } from '../../tools/tool_calling/command_tools/readonly_paths.js'
import { MAX_FILE_BYTES } from '../../relay/client.js'
import { EditedFiles } from '../../relay/edited_files.js'
import type { CliSession } from '../../cli/session.js'
import { getConversationMessages, type Conversation, type MemoryService } from '../../memory/index.js'
import type {
  AskUserHandler,
  AskUserQuestion,
  CommandApprovalHandler,
  CommandApprovalRequest
} from '../../tools/tool_calling/index.js'
import { normalizeAnswers } from '../../tools/tool_calling/index.js'
import { ComputerSync } from '../../relay/computer_sync.js'
import type { LlmProfiles } from './llm_profiles.js'
import { SettingsError } from './llm_settings.js'
import { DEFAULT_LOGO_FIT, fitLogo, type LogoFit } from './logo_fit.js'
import { availableLogos, DEFAULT_LOGO_DIRECTORY, matchLogo } from './model_logos.js'
import type { SearchConfig } from './search_settings.js'
import { RelayRuntimeError } from './relay_runtime.js'
import type { RelayRuntime } from './relay_runtime.js'
import type { RelaySettings } from './relay_settings.js'
import type { WeixinRuntime } from '../../weixin/runtime.js'
import { FolderDialogUnavailableError, pickFolder } from './folder_dialog.js'

const DEFAULT_STATIC_ROOT = fileURLToPath(new URL('../web/', import.meta.url))
const MAX_BODY_BYTES = 64 * 1024
const EFFORTS: ReadonlySet<string> = new Set(['low', 'medium', 'high', 'xhigh', 'max'])
const LOGO_FILE = /^\/api\/model-logos\/([a-z0-9-]+)\.png$/

type UiSession = Pick<CliSession, 'run' | 'snapshot' | 'cd' | 'setPermission' | 'close'>
  & Partial<Pick<CliSession, 'workspaceAccess' | 'resetContext' | 'setTeamMode' | 'postTeamMessage' | 'teamChannel' | 'teamHistory'>>

export interface UiRuntimeOptions {
  disableTeam?: boolean
  memory: Pick<
    MemoryService,
    'manageHistory' | 'growth' | 'startNewConversation' | 'store' | 'currentConversationId' | 'openConversation' | 'switchConversation'
  >
  createSession: (
    requestApproval: CommandApprovalHandler,
    askUser: AskUserHandler
  ) => Promise<UiSession>
  model?: string
  /** 提供后启用模型设置接口；设置作用于主管档案，并以其模型名作为 state.model。 */
  llmProfiles?: Pick<LlmProfiles, 'leadView' | 'updateLead' | 'view' | 'update'>
    & Partial<Pick<LlmProfiles, 'probe'>>
  /** 模型设置保存后调用：把新的主管客户端装到运行期客户端上。 */
  onLeadSaved?: () => void
  searchConfig?: Pick<SearchConfig, 'view' | 'update'>
  weixin?: WeixinRuntime
  /** 提供后启用「手机转交」接口：Relay 地址设置，以及在界面里开启、关闭桥接。 */
  relay?: Pick<RelayRuntime, 'view' | 'start' | 'stop' | 'unpair' | 'campus' | 'archive'> & { settings: RelaySettings }
  /** 电脑界面续聊的同步记录；缺省写入 src/data/computer-sync.json。 */
  computerSync?: ComputerSync
  staticRoot?: string
  /** 模型品牌 logo 所在目录；缺省为 `src/data/llm-logos`。 */
  logoDirectory?: string
}

export interface UiRuntime {
  busy: () => boolean
  server: Server
  close: () => Promise<void>
  /** 当前会话所在的工作区；进程内运行的桥接把手机任务放在这里执行。 */
  workspaceDirectory: () => Promise<string>
  workspaceAccess: CliSession['workspaceAccess']
}

interface ActiveRun {
  life?: AgentRunOptions['life']
  id: string
  controller: AbortController
  text: string
  /** 任务开始前对话已有的消息数，刷新后据此还原「任务之前」的部分 */
  baseMessages: number
  /** 已推送的事件，供刷新后重连的页面回放 */
  events: Array<{ event: string, data: unknown }>
  subscribers: Set<ServerResponse>
}

class HttpError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
  }
}

/** 桥接通道的一次运行：请求保持打开，运行期间的事件与互动请求都写回这条响应。 */
interface BridgeRun {
  controller: AbortController
  /** 本机对话 ID。 */
  conversationId: string
  text: string
  response: ServerResponse
  /** 运行结束后写回的最终结果。 */
  result?: { status: 'done' | 'aborted' | 'error'; text: string; message?: string }
  pendingApprovals: Map<string, (approved: boolean) => void>
  pendingQuestions: Map<string, {
    questions: AskUserQuestion[]
    resolve: (response: Awaited<ReturnType<AskUserHandler>>) => void
  }>
}

export async function createUiRuntime(options: UiRuntimeOptions): Promise<UiRuntime> {
  let active: ActiveRun | undefined
  let runStarting = false
  let bridgeRun: BridgeRun | undefined
  let bridgeStarting = false
  let archiving = false
  let pickingDirectory = false
  let probingLlm = false
  const pendingApprovals = new Map<string, (approved: boolean) => void>()
  const pendingQuestions = new Map<string, {
    questions: AskUserQuestion[]
    resolve: (response: Awaited<ReturnType<AskUserHandler>>) => void
  }>()

  const publish = (event: string, data: unknown): void => {
    if (!active) return
    active.events.push({ event, data })
    for (const subscriber of active.subscribers) writeEvent(subscriber, event, data)
  }
  const rejectPendingApprovals = (): void => {
    for (const resolve of pendingApprovals.values()) resolve(false)
    pendingApprovals.clear()
    for (const pending of pendingQuestions.values()) pending.resolve({ status: 'dismissed' })
    pendingQuestions.clear()
  }
  const requestApproval: CommandApprovalHandler = (request: CommandApprovalRequest, context) => {
    // 桥接通道（手机发来的任务）在运行：互动请求写回桥接，由桥接转发到手机
    const bridged = bridgeRun
    if (bridged) {
      const approvalId = randomUUID()
      writeEvent(bridged.response, 'approval_request', { approvalId, ...request, agentId: context.agentId })
      return new Promise<boolean>((resolve) => { bridged.pendingApprovals.set(approvalId, resolve) })
    }
    if (!active) return Promise.resolve(false)
    const approvalId = randomUUID()
    // agentId 标明是主管还是哪个成员发起的审批
    publish('approval_request', { approvalId, ...request, agentId: context.agentId })
    return new Promise<boolean>((resolve) => {
      pendingApprovals.set(approvalId, resolve)
    })
  }
  const askUser: AskUserHandler = (request) => {
    const bridged = bridgeRun
    if (bridged) {
      const questionId = randomUUID()
      writeEvent(bridged.response, 'question_request', { questionId, ...request })
      return new Promise((resolve) => { bridged.pendingQuestions.set(questionId, { questions: request.questions, resolve }) })
    }
    if (!active) return { status: 'dismissed' }
    const questionId = randomUUID()
    publish('question_request', { questionId, ...request })
    return new Promise((resolve) => {
      pendingQuestions.set(questionId, { questions: request.questions, resolve })
    })
  }
  const rejectBridgeInteractions = (): void => {
    if (!bridgeRun) return
    for (const resolve of bridgeRun.pendingApprovals.values()) resolve(false)
    for (const pending of bridgeRun.pendingQuestions.values()) pending.resolve({ status: 'dismissed' })
    bridgeRun.pendingApprovals.clear()
    bridgeRun.pendingQuestions.clear()
  }
  const session = await options.createSession(requestApproval, askUser)
  const staticRoot = options.staticRoot ?? DEFAULT_STATIC_ROOT
  const logoDirectory = options.logoDirectory ?? DEFAULT_LOGO_DIRECTORY
  const logos = await availableLogos(logoDirectory)

  // 会话按最近一次运行所在的工作区归类，供侧栏分组。
  const recordWorkspace = (): void => {
    const id = options.memory.currentConversationId
    if (!id) return
    try {
      options.memory.store.setConversationWorkspace(id, session.snapshot().workspace.current_directory)
    } catch {
      // 归类失败不影响对话本身
    }
  }

  const state = async (): Promise<Record<string, unknown>> => ({
    ...session.snapshot(),
    model: options.llmProfiles?.leadView().model || options.model || null,
    // 主管模型的品牌 logo，前端用来给回复加头像；未配置模型时为 null
    logo: options.llmProfiles ? await leadLogo(options.llmProfiles.leadView().model, logos, logoDirectory) : null,
    conversation_id: options.memory.currentConversationId,
    running: active !== undefined || runStarting,
    // 桥接通道（手机发来的任务）正在占用会话；此时页面发起任务会返回 409
    bridge_running: bridgeRun !== undefined,
    active_run: active ? { text: active.text, base_messages: active.baseMessages, life: active.life } : null
  })

  // 任务开始前对话已有的消息数；统计失败不影响任务本身
  const countMessages = (): number => {
    const id = options.memory.currentConversationId
    if (!id) return 0
    try {
      return options.memory.store.listMessages(id).length
    } catch {
      return 0
    }
  }

  let previewingGrowth = false
  const server = createServer(async (request, response) => {
    try {
      if (closePromise) throw new HttpError(503, '服务正在退出')
      const url = new URL(request.url ?? '/', 'http://127.0.0.1')
      if (url.pathname === '/api/weixin' && options.weixin) {
        response.setHeader('Cache-Control', 'no-store')
        const local = /^(?:127\.0\.0\.1|localhost)(?::\d+)?$/i
        if (!local.test(request.headers.host ?? '') ||
            (request.headers.origin && !local.test(request.headers.origin.replace(/^http:\/\//, '')))) {
          throw new HttpError(403, '微信设置仅允许本机访问')
        }
        if (request.method === 'GET') {
          sendJson(response, 200, options.weixin.view())
          return
        }
        if (request.method === 'POST') {
          const { action, code } = await readJson(request)
          if (action === 'start' && options.llmProfiles && !options.llmProfiles.leadView().configured) {
            throw new HttpError(409, '请先在模型设置中配置模型')
          }
          try {
            sendJson(response, 200, await options.weixin.action(action, code))
          } catch (error) {
            throw new HttpError(400, (error as NodeJS.ErrnoException).code ? '无法更新本机微信配置' : (error as Error).message)
          }
          return
        }
      }
      if (options.weixin?.busy && request.method !== 'GET' &&
          /^\/api\/(?:history\/|chat\/open\/|settings\/(?:llm|team)$|workspace$|permission$|bridge\/runs$)/.test(url.pathname)) {
        throw new HttpError(409, '正在回复微信消息，请稍后再试')
      }
      if (options.disableTeam && /^\/api\/(?:team-mode|team\/(?:channel|messages)|settings\/team|history\/[^/]+\/team)$/.test(url.pathname)) {
        throw new HttpError(404, '多 Agent 模式已暂停')
      }
      if (url.pathname === '/api/state' && request.method === 'GET') {
        sendJson(response, 200, await state())
        return
      }
      if (url.pathname === '/api/relay/share') {
        const host = request.headers.host ?? ''
        if (!/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(host) ||
            (request.headers.origin && request.headers.origin !== 'http://' + host)) {
          throw new HttpError(403, '文件分享仅允许本机页面访问')
        }
        const sync = options.computerSync ?? new ComputerSync()
        const context = options.memory.currentConversationId
        if (!context || context !== url.searchParams.get('context')) throw new HttpError(409, '当前对话已切换')
        const generation = sync.generation(context)
        response.setHeader('Cache-Control', 'no-store')
        if (request.method === 'GET') {
          const id = url.searchParams.get('id')
          sendJson(response, 200, id ? { status: sync.delivery(id) } : { generation: generation ?? null })
          return
        }
        if (request.method !== 'POST') throw new HttpError(405, '不支持该操作')
        if (!generation || generation !== request.headers['x-enco-generation']) throw new HttpError(409, '手机绑定已变更')
        if (options.relay) {
          const view = await options.relay.view()
          if (!view.paired) throw new HttpError(409, '手机已解绑')
          if (view.phase === 'online' && !view.computerFiles) throw new HttpError(409, '当前 Relay 不支持文件交付')
        }
        if (request.headers['content-type'] !== 'application/octet-stream') throw new HttpError(415, '请选择文件')
        let name: string
        try {
          name = decodeURIComponent(String(request.headers['x-enco-name'] ?? ''))
          if (!name || name.length > 255 || name.trim() !== name || name.startsWith('.') ||
              /[\\/:<>|?*"\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(name) ||
              /^(?:llm-settings|llm-profiles|relay-settings|search-settings|weixin|computer-sync)\.json$/iu.test(name)) throw new Error()
          assertNonSensitivePath(name)
        } catch {
          throw new HttpError(400, '文件名不合法或文件受限')
        }
        const chunks: Buffer[] = []
        let size = 0
        for await (const chunk of request) {
          size += chunk.length
          if (size > MAX_FILE_BYTES) throw new HttpError(413, '文件超过 16 MiB')
          chunks.push(chunk)
        }
        if (context !== options.memory.currentConversationId || active || bridgeRun || runStarting || bridgeStarting || archiving) {
          throw new HttpError(409, '对话已切换或忙碌，请稍后再试')
        }
        try {
          const id = sync.share(context, generation, name, Buffer.concat(chunks))
          sendJson(response, 202, { id })
        } catch {
          throw new HttpError(409, '未能入队，请检查手机绑定与本机空间')
        }
        return
      }
      if (url.pathname === '/api/growth/card' && request.method === 'GET') {
        const growth = options.memory.growth
        if (!growth) throw new HttpError(503, '成长账本未启用')
        const period = url.searchParams.get('period')
        if (period !== 'week' && period !== 'term') throw new HttpError(400, '请选择周报或学期总结')
        const report = growth.review(period)
        const card = await import('../../growth/card.js').then(module => module.renderReviewCard(report))
          .catch(() => { throw new HttpError(503, '成长卡片生成失败，请检查本机中文字体') })
        response.writeHead(200, {
          'Content-Type': 'image/png', 'Cache-Control': 'private, no-store',
          'Cross-Origin-Resource-Policy': 'same-origin'
        })
        response.end(card)
        return
      }
      if (url.pathname === '/api/growth' && request.method === 'GET') {
        const growth = options.memory.growth
        if (!growth) throw new HttpError(503, '成长账本未启用')
        const offset = integerParam(url, 'offset', 0, 0, Number.MAX_SAFE_INTEGER)
        const result = growth.store.query({ offset })
        if (offset === 0 && url.searchParams.get('reviews') === '1') {
          const now = new Date()
          sendJson(response, 200, { ...result, reviews: { week: growth.review('week', now), term: growth.review('term', now) } })
        } else {
          sendJson(response, 200, result)
        }
        return
      }
      if (url.pathname === '/api/growth/initialize' && request.method === 'POST') {
        const growth = options.memory.growth
        if (!growth) throw new HttpError(503, '成长账本未启用')
        const body = await readJson(request)
        if (active || runStarting || bridgeRun || bridgeStarting || archiving || previewingGrowth) {
          throw new HttpError(409, '任务期间不能初始化档案')
        }
        try {
          growth.store.initialize(body)
        } catch (error) {
          if (!(error instanceof ToolError)) throw error
          throw new HttpError(error.code === 'conflict' ? 409 : 400, error.message)
        }
        sendJson(response, 200, { ok: true })
        return
      }
      if (url.pathname === '/api/growth/preview' && request.method === 'POST') {
        const growth = options.memory.growth
        if (!growth) throw new HttpError(503, '成长账本未启用')
        const { text } = await readJson(request)
        if (typeof text !== 'string' || !text.trim() || text.length > 12000) {
          throw new HttpError(400, '材料须包含 1 至 12000 个字符')
        }
        if (previewingGrowth || active || runStarting || bridgeRun || bridgeStarting || archiving) {
          throw new HttpError(409, '正在处理其他任务，请稍后重试')
        }
        previewingGrowth = true
        try {
          sendJson(response, 200, { events: await growth.preview(text.trim()) })
        } catch (error) {
          if (error instanceof ToolError && error.code === 'sensitive') throw new HttpError(400, '请先移除材料中的敏感信息')
          throw new HttpError(502, '材料整理失败，请检查模型设置或缩短材料后重试')
        } finally {
          previewingGrowth = false
        }
        return
      }
      const growthMatch = /^\/api\/growth\/([1-9]\d*)$/.exec(url.pathname)
      if (growthMatch && (request.method === 'PUT' || request.method === 'DELETE')) {
        const growth = options.memory.growth
        if (!growth) throw new HttpError(503, '成长账本未启用')
        const body = await readJson(request)
        if (active || runStarting || bridgeRun || bridgeStarting || archiving) throw new HttpError(409, '任务期间不能修改档案')
        const id = Number(growthMatch[1])
        const { message_id: messageId, version } = body
        if (!Number.isSafeInteger(id) || typeof messageId !== 'number' || !Number.isSafeInteger(messageId)
          || typeof version !== 'number' || !Number.isSafeInteger(version)) throw new HttpError(400, '记录编号或版本无效')
        try {
          growth.store.revise(id, messageId, version, body.event, request.method === 'DELETE')
        } catch (error) {
          if (!(error instanceof ToolError)) throw error
          throw new HttpError(error.code === 'not_found' ? 404 : error.code === 'conflict' ? 409 : 400, error.message)
        }
        sendJson(response, 200, { ok: true })
        return
      }
      if (url.pathname === '/api/history' && request.method === 'GET') {
        const limit = integerParam(url, 'limit', 20, 1, 50)
        const beforeValue = url.searchParams.get('before')
        const beforeId = url.searchParams.get('before_id')
        if ((beforeValue === null) !== (beforeId === null) || beforeId === '') {
          throw new HttpError(400, 'before 和 before_id 必须同时提供')
        }
        const before = beforeValue === null || beforeId === null
          ? undefined
          : { lastMessageAt: integerParam(url, 'before', 0, 0, Number.MAX_SAFE_INTEGER), id: beforeId }
        // 进行中的对话也列出来：手机发来的对话会一直保持进行中，只列已归档的会看不到它们
        const rows = options.memory.store.listAllConversations({ limit: limit + 1, ...(before ? { before } : {}) })
        const hasMore = rows.length > limit
        const conversations = rows.slice(0, limit)
        const last = conversations.at(-1)
        sendJson(response, 200, {
          conversations: conversations.map(historyConversation),
          has_more: hasMore,
          next_before: hasMore && last
            ? { last_message_at: last.lastMessageAt, id: last.id }
            : null
        })
        return
      }
      const historyItemMatch = /^\/api\/history\/([^/]+)$/.exec(url.pathname)
      if (historyItemMatch && (request.method === 'PATCH' || request.method === 'DELETE')) {
        let id: string
        try {
          id = decodeURIComponent(historyItemMatch[1] as string)
        } catch {
          throw new HttpError(400, '历史会话 ID 无效')
        }
        const body = request.method === 'PATCH' ? await readJson(request) : null
        if (active || runStarting || bridgeRun || bridgeStarting || archiving || options.weixin?.busy) {
          throw new HttpError(409, '任务执行期间不能管理对话')
        }
        if (body && body.archived === undefined) {
          const title = typeof body.title === 'string' ? body.title.trim() : ''
          if (!title || title.length > 100) throw new HttpError(400, '标题需为 1-100 个字符')
          if (!options.memory.store.renameClosedConversation(id, title)) {
            throw new HttpError(404, '历史会话不存在')
          }
        } else {
          if (body && typeof body.archived !== 'boolean') throw new HttpError(400, 'archived 必须是布尔值')
          const action = !body ? 'delete' : body.archived ? 'archive' : 'restore'
          const wasCurrent = id === options.memory.currentConversationId
          archiving = true
          try {
            if (!await options.memory.manageHistory(id, action)) throw new HttpError(404, '历史会话不存在')
            if (wasCurrent && action !== 'restore') session.resetContext?.()
          } finally {
            archiving = false
          }
        }
        sendJson(response, 200, { ok: true })
        return
      }
      const historyMessagesMatch = /^\/api\/history\/([^/]+)\/messages$/.exec(url.pathname)
      if (historyMessagesMatch && request.method === 'GET') {
        let id: string
        try {
          id = decodeURIComponent(historyMessagesMatch[1] as string)
        } catch {
          throw new HttpError(400, '历史会话 ID 无效')
        }
        const conversation = options.memory.store.findConversation(id)
        const isCurrent = id === options.memory.currentConversationId
        // 进行中和已归档的对话都可以回看
        if (!conversation) throw new HttpError(404, '历史会话不存在')
        const offset = integerParam(url, 'offset', 0, 0, Number.MAX_SAFE_INTEGER)
        const limit = integerParam(url, 'limit', 50, 1, 100)
        const page = getConversationMessages(options.memory.store, id, offset, limit, true)
        if (options.memory.growth && page.messages.some(m => m.role === 'user')) {
          const entries = lifeHistory(options.memory.store, id, offset, limit)
          page.messages.forEach((message, i) => {
            if (entries[i]) Object.assign(message, { life: entries[i] })
          })
        }
        sendJson(response, 200, {
          ...page,
          conversation: historyConversation(conversation),
          read_only: !isCurrent
        })
        return
      }
      const historyTeamMatch = /^\/api\/history\/([^/]+)\/team$/.exec(url.pathname)
      if (historyTeamMatch && request.method === 'GET') {
        let id: string
        try {
          id = decodeURIComponent(historyTeamMatch[1] as string)
        } catch {
          throw new HttpError(400, '历史会话 ID 无效')
        }
        const conversation = options.memory.store.findConversation(id)
        if (!conversation) throw new HttpError(404, '历史会话不存在')
        // 只读回看：该会话下每次团队运行的成员、轨迹、评价与频道消息
        sendJson(response, 200, { runs: session.teamHistory?.(id) ?? [] })
        return
      }
      if (url.pathname === '/api/settings/llm/probe' && request.method === 'POST' && options.llmProfiles) {
        const { probe } = options.llmProfiles
        if (!probe) throw new HttpError(501, '当前不支持模型探测')
        if (probingLlm) throw new HttpError(409, '正在探测模型，请稍候')
        probingLlm = true
        try {
          sendJson(response, 200, await probe.call(options.llmProfiles, await readJson(request)))
        } catch (error) {
          if (error instanceof SettingsError) throw new HttpError(400, error.message)
          throw error
        } finally {
          probingLlm = false
        }
        return
      }
      if (url.pathname === '/api/settings/search' && options.searchConfig) {
        if (request.method === 'GET') {
          sendJson(response, 200, options.searchConfig.view())
          return
        }
        if (request.method === 'PUT') {
          const body = await readJson(request)
          try {
            sendJson(response, 200, await options.searchConfig.update(body))
          } catch (error) {
            if (error instanceof SettingsError) throw new HttpError(400, error.message)
            throw error
          }
          return
        }
      }
      // 手机转交：Relay 地址、桥接状态，以及开启、关闭、解除绑定
      if (url.pathname.startsWith('/api/relay') && options.relay) {
        await handleRelay(url, request, response, options.relay)
        return
      }
      // 团队设置：模型档案列表（不含 Key）、主管档案与并发上限
      if (url.pathname === '/api/settings/team' && options.llmProfiles) {
        if (request.method === 'GET') {
          sendJson(response, 200, options.llmProfiles.view())
          return
        }
        if (request.method === 'PUT') {
          if (active || runStarting || bridgeRun) throw new HttpError(409, '任务运行期间不能修改模型配置')
          const body = await readJson(request)
          try {
            const view = await options.llmProfiles.update(body)
            options.onLeadSaved?.()
            sendJson(response, 200, view)
          } catch (error) {
            if (error instanceof SettingsError) throw new HttpError(400, error.message)
            throw error
          }
          return
        }
      }
      if (url.pathname === '/api/settings/llm' && options.llmProfiles) {
        if (request.method === 'GET') {
          sendJson(response, 200, options.llmProfiles.leadView())
          return
        }
        if (request.method === 'PUT') {
          if (active || runStarting || bridgeRun) throw new HttpError(409, '任务运行期间不能修改模型配置')
          const body = await readJson(request)
          try {
            const view = await options.llmProfiles.updateLead(body)
            options.onLeadSaved?.()
            sendJson(response, 200, view)
          } catch (error) {
            if (error instanceof SettingsError) throw new HttpError(400, error.message)
            throw error
          }
          return
        }
      }
      if (url.pathname === '/api/model-logo' && request.method === 'GET') {
        const model = url.searchParams.get('model') ?? ''
        if (model.length > 200) throw new HttpError(400, 'model 参数过长')
        const present = await availableLogos(logoDirectory)
        const matched = matchLogo(model)
        sendJson(response, 200, resolveLogo(
          model,
          present,
          matched ? await logoFit(logoDirectory, matched.file) : DEFAULT_LOGO_FIT
        ))
        return
      }
      const logoMatch = LOGO_FILE.exec(url.pathname)
      if (logoMatch && (request.method === 'GET' || request.method === 'HEAD')) {
        // 文件名只允许小写字母、数字和连字符；路径固定在 logo 目录内
        const file = path.join(logoDirectory, `${logoMatch[1] as string}.png`)
        const relation = path.relative(logoDirectory, file)
        if (relation.startsWith('..') || path.isAbsolute(relation)) {
          throw new HttpError(403, '资源路径越界')
        }
        let info
        try {
          info = await stat(file)
        } catch {
          throw new HttpError(404, 'logo 不存在')
        }
        if (!info.isFile()) throw new HttpError(404, 'logo 不存在')
        response.writeHead(200, {
          'Content-Type': 'image/png',
          'Content-Length': info.size,
          'Cache-Control': 'public, max-age=86400'
        })
        if (request.method === 'HEAD') {
          response.end()
        } else {
          createReadStream(file).pipe(response)
        }
        return
      }
      if (url.pathname === '/api/directories' && request.method === 'GET') {
        const current = session.snapshot().workspace.current_directory
        sendJson(response, 200, await listDirectories(url.searchParams.get('path') ?? current, current))
        return
      }
      if (url.pathname === '/api/pick-directory' && request.method === 'POST') {
        if (pickingDirectory) throw new HttpError(409, '文件夹选择对话框已打开')
        pickingDirectory = true
        try {
          const start = session.snapshot().workspace.current_directory
          sendJson(response, 200, { path: await pickFolder(start) })
        } catch (error) {
          if (error instanceof FolderDialogUnavailableError) throw new HttpError(501, error.message)
          throw error
        } finally {
          pickingDirectory = false
        }
        return
      }
      if (url.pathname === '/api/workspace' && request.method === 'POST') {
        if (active || bridgeRun) throw new HttpError(409, '任务运行期间不能切换工作区')
        const body = await readJson(request)
        if (typeof body.path !== 'string' || !body.path.trim()) {
          throw new HttpError(400, 'path 不能为空')
        }
        sendJson(response, 200, {
          ...await session.cd(body.path.trim()),
          running: false
        })
        return
      }
      if (url.pathname === '/api/permission' && request.method === 'POST') {
        if (active || bridgeRun) throw new HttpError(409, '任务运行期间不能切换权限')
        const body = await readJson(request)
        const mode = body.mode
        if (mode !== 'workspace' && mode !== 'approval') {
          throw new HttpError(400, 'mode 必须是 workspace 或 approval')
        }
        sendJson(response, 200, {
          ...await session.setPermission(mode),
          running: false
        })
        return
      }
      if (url.pathname === '/api/team-mode' && request.method === 'POST') {
        if (active || runStarting || bridgeRun) throw new HttpError(409, '任务运行期间不能切换多 Agent 模式')
        if (!session.setTeamMode) throw new HttpError(501, '当前会话不支持多 Agent 模式')
        const body = await readJson(request)
        if (typeof body.enabled !== 'boolean') {
          throw new HttpError(400, 'enabled 必须是布尔值')
        }
        try {
          sendJson(response, 200, {
            ...await session.setTeamMode(body.enabled),
            running: false
          })
        } catch (error) {
          throw new HttpError(400, error instanceof Error ? error.message : '无法切换多 Agent 模式')
        }
        return
      }
      // 频道：读取当前成员与消息；用户在运行中发消息到频道（@ 成员或广播）
      if (url.pathname === '/api/team/channel' && request.method === 'GET') {
        sendJson(response, 200, session.teamChannel?.() ?? { active: false, roles: [], messages: [] })
        return
      }
      if (url.pathname === '/api/team/messages' && request.method === 'POST') {
        if (!session.postTeamMessage) throw new HttpError(501, '当前会话不支持多 Agent 模式')
        const body = await readJson(request)
        const content = typeof body.content === 'string' ? body.content.trim() : ''
        if (!content || content.length > 10000) throw new HttpError(400, 'content 需为 1-10000 个字符')
        try {
          sendJson(response, 200, session.postTeamMessage(content))
        } catch (error) {
          throw new HttpError(409, error instanceof Error ? error.message : '消息未发送')
        }
        return
      }
      if (url.pathname === '/api/runs/stream' && request.method === 'GET') {
        if (!active) throw new HttpError(404, '当前没有正在执行的任务')
        const run = active
        response.writeHead(200, SSE_HEADERS)
        response.flushHeaders()
        // 已处理过的审批/提问不再回放，避免刷新后又出现一张已失效的卡片
        for (const { event, data } of run.events) {
          const record = data as Record<string, string>
          if (event === 'approval_request' && !pendingApprovals.has(record.approvalId as string)) continue
          if (event === 'question_request' && !pendingQuestions.has(record.questionId as string)) continue
          writeEvent(response, event, data)
        }
        run.subscribers.add(response)
        response.on('close', () => run.subscribers.delete(response))
        return
      }
      // 把一条历史对话设为当前对话，之后可以在里面继续发消息；已归档的对话会重新打开
      const chatOpenMatch = /^\/api\/chat\/open\/([^/]+)$/.exec(url.pathname)
      if (chatOpenMatch && request.method === 'POST') {
        if (active || runStarting || archiving || bridgeRun || bridgeStarting) {
          throw new HttpError(409, '任务运行或归档期间不能切换对话')
        }
        const target = decodeURIComponent(chatOpenMatch[1] as string)
        if (!(await options.memory.switchConversation?.(target))) throw new HttpError(404, '对话不存在')
        sendJson(response, 200, await state())
        return
      }
      if (url.pathname === '/api/chat/new' && request.method === 'POST') {
        if (active || runStarting || archiving || bridgeRun || bridgeStarting) {
          throw new HttpError(409, '任务运行或归档期间不能新建对话')
        }
        archiving = true
        try {
          await options.memory.startNewConversation()
          sendJson(response, 200, await state())
        } finally {
          archiving = false
        }
        return
      }
      if (url.pathname === '/api/approvals' && request.method === 'POST') {
        const body = await readJson(request)
        if (typeof body.id !== 'string' || typeof body.approved !== 'boolean') {
          throw new HttpError(400, '审批参数无效')
        }
        const resolve = pendingApprovals.get(body.id)
        if (!resolve) throw new HttpError(404, '审批请求不存在或已处理')
        pendingApprovals.delete(body.id)
        resolve(body.approved)
        sendJson(response, 200, { ok: true })
        return
      }
      if (url.pathname === '/api/questions' && request.method === 'POST') {
        const body = await readJson(request)
        if (typeof body.id !== 'string') throw new HttpError(400, '问题参数无效')
        const pending = pendingQuestions.get(body.id)
        if (!pending) throw new HttpError(404, '问题不存在或已处理')
        if (body.dismissed === true) {
          pendingQuestions.delete(body.id)
          pending.resolve({ status: 'dismissed' })
        } else {
          let answers
          try {
            answers = normalizeAnswers(pending.questions, body.answers)
          } catch (error) {
            throw new HttpError(400, error instanceof Error ? error.message : '答案无效')
          }
          pendingQuestions.delete(body.id)
          pending.resolve({ status: 'answered', answers })
        }
        sendJson(response, 200, { ok: true })
        return
      }
      if (url.pathname === '/api/runs/stop' && request.method === 'POST') {
        const stopped = active !== undefined
        active?.controller.abort()
        rejectPendingApprovals()
        sendJson(response, 200, { stopped })
        return
      }
      if (url.pathname === '/api/runs' && request.method === 'POST') {
        // 手机发来的任务正在执行：会话被桥接占用，说明具体原因，页面据此不重试
        if (bridgeRun || bridgeStarting) throw new HttpError(409, '正在处理手机发来的任务，结束后才能发送')
        if (active || runStarting || archiving) {
          throw new HttpError(409, '已有任务正在执行或归档')
        }
        runStarting = true
        try {
          const body = await readJson(request)
          if (typeof body.text !== 'string' || !body.text.trim()) {
            throw new HttpError(400, 'text 不能为空')
          }
          const effort = parseEffort(body.effort)
          let life: AgentRunOptions['life']
          if (body.life !== undefined) {
            const value = body.life as Record<string, unknown> | null
            const historyId = value?.historyId
            if (historyId !== undefined && (typeof historyId !== 'string' || !historyId || historyId.length > 128)) {
              throw new HttpError(400, '历史对话编号无效')
            }
            if (typeof value?.id !== 'string' || !/^[a-f0-9-]{36}$/.test(value.id)
              || typeof value.start !== 'boolean' || body.rewind_user_index !== undefined
              || (!historyId && !body.expected_conversation_id) || body.text.length > 3000) {
              throw new HttpError(400, '请检查存档和消息长度（最多 3000 字）')
            }
            life = { id: value.id, start: value.start, historyId }
          }
          if (body.expected_conversation_id !== undefined && body.expected_conversation_id !== options.memory.currentConversationId) {
            throw new HttpError(412, '当前对话已切换，请重新打开要继续的对话')
          }
          // 修改/重试：从第 N 条用户消息起截断当前对话，再用新文本重新生成
          if (body.rewind_user_index !== undefined) {
            const index = body.rewind_user_index
            const id = options.memory.currentConversationId
            if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) {
              throw new HttpError(400, 'rewind_user_index 必须是非负整数')
            }
            if (!id || !options.memory.store.truncateFromUserMessage(id, index)) {
              throw new HttpError(404, '找不到要修改的消息')
            }
            session.resetContext?.()
          }
          await runAgent({
            text: body.text.trim(),
            life,
            baseMessages: countMessages(),
            ...(effort !== undefined ? { effort } : {}),
            context: options.memory.currentConversationId,
            computerSync: options.computerSync ?? new ComputerSync(),
            response,
            session,
            setActive: (run) => { active = run },
            clearActive: () => { active = undefined },
            publish,
            rejectPendingApprovals,
            recordWorkspace
          })
        } finally {
          runStarting = false
        }
        return
      }
      // ---- 桥接通道：独立的桥接进程把手机发来的任务交给这里按对话 ID 执行 ----
      const bridgeMatch = /^\/api\/bridge\/([a-z-]+)(?:\/([^/]+))?$/.exec(url.pathname)
      if (bridgeMatch) {
        await handleBridge(bridgeMatch[1] as string, bridgeMatch[2], request, response, {
          memory: options.memory,
          session,
          getRun: () => bridgeRun,
          setRun: (run) => { bridgeRun = run },
          starting: () => bridgeStarting,
          setStarting: (value) => { bridgeStarting = value },
          busy: () => active !== undefined || runStarting || archiving,
          rejectBridge: rejectBridgeInteractions,
          recordWorkspace
        })
        return
      }
      if (url.pathname.startsWith('/api/')) {
        throw new HttpError(404, 'API 不存在')
      }
      await serveStatic(request, response, staticRoot, url.pathname)
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 500
      const message = error instanceof Error ? error.message : '服务器内部错误'
      if (!response.headersSent) {
        sendJson(response, status, { error: message })
      } else if (!response.writableEnded) {
        response.end()
      }
    }
  })

  let closePromise: Promise<void> | undefined
  return {
    server,
    busy: () => !!(active || runStarting || bridgeRun || bridgeStarting || archiving || previewingGrowth || options.weixin?.busy),
    workspaceAccess: () => {
      if (!session.workspaceAccess) throw new Error('当前会话没有可用工作区')
      return session.workspaceAccess()
    },
    workspaceDirectory: async () => session.snapshot().workspace.current_directory,
    close: () => closePromise ??= (async () => {
      active?.controller.abort()
      rejectPendingApprovals()
      bridgeRun?.controller.abort()
      rejectBridgeInteractions()
      // 进程内运行的桥接随之停止，正在执行的手机任务会被中止
      await options.relay?.stop()
      await options.weixin?.stop()
      server.closeAllConnections()
      await new Promise<void>((resolve, reject) => {
        server.close((error) => {
          if (error && (error as NodeJS.ErrnoException).code !== 'ERR_SERVER_NOT_RUNNING') {
            reject(error)
          } else {
            resolve()
          }
        })
      })
      await session.close()
    })()
  }
}

interface BridgeHandleOptions {
  /** 记忆服务；没有对话切换能力时桥接通道不可用。 */
  memory: UiRuntimeOptions['memory']
  session: UiSession
  getRun: () => BridgeRun | undefined
  setRun: (run: BridgeRun | undefined) => void
  starting: () => boolean
  setStarting: (value: boolean) => void
  busy: () => boolean
  /** 桥接通道的互动请求全部作废。 */
  rejectBridge: () => void
  recordWorkspace: () => void
}

/** 手机转交接口：`/api/relay` 下的状态、地址设置与启停。 */
async function handleRelay(
  url: URL,
  request: IncomingMessage,
  response: ServerResponse,
  relay: NonNullable<UiRuntimeOptions['relay']>
): Promise<void> {
  const route = url.pathname.slice('/api/relay'.length)
  if (route === '/campus' || route === '/archive') {
    if (request.method !== 'GET') throw new HttpError(405, '手机数据仅供查看')
    const host = request.headers.host ?? ''
    if (!/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/i.test(host) ||
        (request.headers.origin && request.headers.origin !== 'http://' + host)) {
      throw new HttpError(403, '手机数据仅允许本机页面访问')
    }
    const snapshot = await (route === '/campus' ? relay.campus() : relay.archive())
      .catch(() => { throw new HttpError(500, '读取手机数据失败') })
    sendJson(response, 200, snapshot)
    return
  }
  if (route === '' && request.method === 'GET') {
    sendJson(response, 200, await relay.view())
    return
  }
  if (route === '/settings') {
    if (request.method === 'GET') {
      sendJson(response, 200, relay.settings.view())
      return
    }
    if (request.method === 'PUT') {
      // 运行中改地址需要重连：先关闭再修改
      if ((await relay.view()).running) throw new HttpError(409, '请先关闭桥接，再修改 Relay 地址')
      const body = await readJson(request)
      try {
        sendJson(response, 200, await relay.settings.update(body))
      } catch (error) {
        if (error instanceof SettingsError) throw new HttpError(400, error.message)
        throw error
      }
      return
    }
  }
  if (request.method === 'POST') {
    if (route === '/start') {
      try {
        await relay.start()
      } catch (error) {
        // 地址无效、身份文件无法建立等：在连接之前就能发现的问题
        if (error instanceof SettingsError) throw new HttpError(400, error.message)
        throw error
      }
      sendJson(response, 200, await relay.view())
      return
    }
    if (route === '/stop') {
      await relay.stop()
      sendJson(response, 200, await relay.view())
      return
    }
    if (route === '/unpair') {
      try {
        await relay.unpair()
      } catch (error) {
        // 还没有绑定手机：没有可解除的绑定
        if (error instanceof RelayRuntimeError) throw new HttpError(409, error.message)
        throw error
      }
      sendJson(response, 200, await relay.view())
      return
    }
  }
  throw new HttpError(404, '接口不存在')
}

/**
 * 桥接通道：`POST /api/bridge/runs` 按本机对话 ID 运行，整个响应是一条 SSE 流，
 * 事件与页面通道相同，最后一条是 `run_end`。
 */
async function handleBridge(
  action: string,
  _argument: string | undefined,
  request: IncomingMessage,
  response: ServerResponse,
  options?: BridgeHandleOptions
): Promise<void> {
  if (!options) throw new HttpError(501, '当前不支持桥接通道')
  const method = request.method
  if (action === 'runs' && method === 'POST') {
    if (options.busy() || options.starting()) {
      throw new HttpError(409, '已有任务正在执行')
    }
    const body = await readJson(request)
    if (typeof body.text !== 'string' || !body.text.trim()) throw new HttpError(400, 'text 不能为空')
    if (body.conversation_id !== undefined && (typeof body.conversation_id !== 'string' || !body.conversation_id)) {
      throw new HttpError(400, 'conversation_id 无效')
    }
    if (body.new_conversation !== undefined && typeof body.new_conversation !== 'boolean') {
      throw new HttpError(400, 'new_conversation 必须是布尔值')
    }
    if (body.model_note !== undefined && typeof body.model_note !== 'string') {
      throw new HttpError(400, 'model_note 必须是字符串')
    }
    const effort = parseEffort(body.effort)
    options.setStarting(true)
    try {
      const conversationId = await selectConversation(options.memory, body)
      // 这条对话由手机上的任务发起，在界面上用「来自手机」标出
      options.memory.store.setConversationSource(conversationId, 'phone')
      // 手机发来的新对话一律在默认工作区里处理，不受电脑界面当前所在文件夹的影响
      if (body.new_conversation === true) {
        const snapshot = options.session.snapshot()
        if (snapshot.workspace.current_directory !== snapshot.workspace.default_directory) {
          await options.session.cd(snapshot.workspace.default_directory)
        }
      }
      await runBridgeAgent({
        text: body.text.trim(),
        modelNote: typeof body.model_note === 'string' ? body.model_note : undefined,
        conversationId,
        newConversation: body.new_conversation === true,
        effort,
        response,
        session: options.session,
        getRun: options.getRun,
        setRun: options.setRun,
        rejectBridge: options.rejectBridge,
        recordWorkspace: options.recordWorkspace
      })
    } finally {
      options.setStarting(false)
    }
    return
  }
  if (action === 'approvals' && method === 'POST') {
    const body = await readJson(request)
    if (typeof body.id !== 'string' || typeof body.approved !== 'boolean') {
      throw new HttpError(400, '审批参数无效')
    }
    const run = options.getRun()
    const resolve = run?.pendingApprovals.get(body.id)
    if (!resolve) throw new HttpError(404, '审批请求不存在或已处理')
    run?.pendingApprovals.delete(body.id)
    resolve(body.approved)
    sendJson(response, 200, { ok: true })
    return
  }
  if (action === 'questions' && method === 'POST') {
    const body = await readJson(request)
    if (typeof body.id !== 'string') throw new HttpError(400, '问题参数无效')
    const run = options.getRun()
    const pending = run?.pendingQuestions.get(body.id)
    if (!pending) throw new HttpError(404, '问题不存在或已处理')
    if (body.dismissed === true) {
      run?.pendingQuestions.delete(body.id)
      pending.resolve({ status: 'dismissed' })
    } else {
      let answers
      try {
        answers = normalizeAnswers(pending.questions, body.answers)
      } catch (error) {
        throw new HttpError(400, error instanceof Error ? error.message : '答案无效')
      }
      run?.pendingQuestions.delete(body.id)
      pending.resolve({ status: 'answered', answers })
    }
    sendJson(response, 200, { ok: true })
    return
  }
  if (action === 'stop' && method === 'POST') {
    const run = options.getRun()
    if (run) run.controller.abort()
    options.rejectBridge()
    sendJson(response, 200, { stopped: run !== undefined })
    return
  }
  throw new HttpError(404, '桥接接口不存在')
}

/**
 * 决定这次运行写哪条对话：
 * - `new_conversation: true`：新建一条对话并切换过去；
 * - `conversation_id`：切换到这条未归档的对话（续聊），已归档或不存在时返回 404；
 * - 都没有：沿用当前对话，当前没有进行中的对话时新建一条。
 */
async function selectConversation(
  memory: UiRuntimeOptions['memory'],
  body: Record<string, unknown>
): Promise<string> {
  if (body.new_conversation === true) return openConversation(memory)
  const conversationId = body.conversation_id as string | undefined
  if (conversationId !== undefined) {
    if (!(await memory.switchConversation?.(conversationId))) throw new HttpError(404, '对话不存在或已归档')
    return conversationId
  }
  return memory.currentConversationId ?? openConversation(memory)
}

/** 新建一条对话并切换过去；记忆服务不支持时桥接通道不可用。 */
async function openConversation(memory: UiRuntimeOptions['memory']): Promise<string> {
  const id = await memory.openConversation?.()
  if (!id) throw new HttpError(501, '当前不支持桥接通道')
  return id
}

interface RunBridgeOptions {
  text: string
  /** 只发给模型的说明（来自手机的任务、怎样交付文件），不写入对话记录。 */
  modelNote?: string
  conversationId: string
  /** 新建的对话：流的第一条事件带上 ID，桥接据此向 Relay 上报 context_created。 */
  newConversation: boolean
  effort?: AgentRunOptions['effort']
  response: ServerResponse
  session: UiSession
  getRun: () => BridgeRun | undefined
  setRun: (run: BridgeRun | undefined) => void
  rejectBridge: () => void
  recordWorkspace: () => void
}

async function runBridgeAgent(options: RunBridgeOptions): Promise<void> {
  const { response, session } = options
  response.writeHead(200, SSE_HEADERS)
  response.flushHeaders()
  if (options.newConversation) writeEvent(response, 'conversation_started', { conversation_id: options.conversationId })

  const run: BridgeRun = {
    controller: new AbortController(),
    conversationId: options.conversationId,
    text: options.text,
    response,
    pendingApprovals: new Map(),
    pendingQuestions: new Map()
  }
  options.setRun(run)
  // 桥接断开（进程退出、连接中断）即中止任务，不在后台留下没人接收结果的工作
  response.on('close', () => { run.controller.abort() })

  let outcome: NonNullable<BridgeRun['result']>
  try {
    const result = await session.run({
      text: options.text,
      ...(options.modelNote !== undefined ? { modelNote: options.modelNote } : {}),
      ...(options.effort !== undefined ? { effort: options.effort } : {}),
      signal: run.controller.signal,
      onEvent: (event) => {
        const mapped = mapAgentEvent(event)
        if (mapped) writeEvent(response, mapped.event, mapped.data)
      }
    })
    outcome = { status: 'done', text: result.text }
  } catch (error) {
    outcome = {
      status: run.controller.signal.aborted ? 'aborted' : 'error',
      text: '',
      message: error instanceof Error ? error.message : '执行失败'
    }
  } finally {
    options.rejectBridge()
    options.recordWorkspace()
    options.setRun(undefined)
  }
  writeEvent(response, 'run_end', {
    status: outcome.status,
    conversation_id: run.conversationId,
    text: outcome.text,
    ...(outcome.message ? { message: outcome.message } : {})
  })
  if (!response.writableEnded) response.end()
}
function mapAgentEvent(event: AgentEvent): { event: string; data: unknown } | undefined {
  switch (event.type) {
    case 'text_delta':
      return { event: 'message_delta', data: { agentId: event.agentId, text: event.text } }
    case 'tool_call':
      return { event: 'tool_call', data: { agentId: event.agentId, callId: event.call.id, name: event.call.name, args: event.call.arguments } }
    case 'tool_result':
      return { event: 'tool_result', data: { agentId: event.agentId, callId: event.toolUseId, result: event.result } }
    default:
      return undefined
  }
}

interface RunAgentOptions {
  life?: AgentRunOptions['life']
  text: string
  baseMessages: number
  /** 这个对话由手机发起时，把这一轮的消息记下来，等桥接同步给 Relay。 */
  context: string | null | undefined
  computerSync: ComputerSync
  effort?: AgentRunOptions['effort']
  response: ServerResponse
  session: UiSession
  setActive: (run: ActiveRun) => void
  clearActive: () => void
  publish: (event: string, data: unknown) => void
  rejectPendingApprovals: () => void
  recordWorkspace: () => void
}

const SSE_HEADERS = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-cache, no-transform',
  Connection: 'keep-alive',
  'X-Accel-Buffering': 'no'
}

async function runAgent(options: RunAgentOptions): Promise<void> {
  const { response, session } = options
  response.writeHead(200, SSE_HEADERS)
  response.flushHeaders()

  const run: ActiveRun = {
    life: options.life,
    id: randomUUID(),
    controller: new AbortController(),
    text: options.text,
    baseMessages: options.baseMessages,
    events: [],
    subscribers: new Set([response])
  }
  options.setActive(run)
  // 页面断开（刷新、关闭）不中止任务：它在后台继续，页面重连后回放事件；中止走 /api/runs/stop
  response.on('close', () => run.subscribers.delete(response))

  options.publish('run_start', { runId: run.id })
  // 这一轮里电脑改过的文件，运行结束后同步给手机，在手机上显示为产物
  const editedFiles = new EditedFiles()
  const workspace = session.snapshot().workspace.current_directory
  let generation: string | undefined
  try {
    if (options.context) generation = options.computerSync.generation(options.context)
  } catch {
    process.stderr.write('无法读取手机绑定，本轮未同步。\n')
  }
  // 主管与成员的事件都带 agentId：前端据此把成员轨迹放进各自的页签
  const onEvent = (event: AgentEvent): void => {
    editedFiles.observe(event)
    switch (event.type) {
      case 'text_delta':
        options.publish('message_delta', { agentId: event.agentId, text: event.text })
        break
      case 'thinking_delta':
        options.publish('thinking_delta', { agentId: event.agentId, text: event.text })
        break
      case 'llm_speed':
        options.publish('llm_speed', {
          agentId: event.agentId,
          outputTokens: event.outputTokens,
          generationMs: event.generationMs
        })
        break
      case 'tool_call':
        options.publish('tool_call', {
          agentId: event.agentId,
          callId: event.call.id,
          name: event.call.name,
          args: event.call.arguments
        })
        break
      case 'tool_result':
        options.publish('tool_result', {
          agentId: event.agentId,
          callId: event.toolUseId,
          result: event.result
        })
        break
      case 'agent_spawned':
        options.publish('agent_spawned', {
          agentId: event.agentId,
          model: event.model,
          role: event.role,
          task: event.task
        })
        break
      case 'agent_status':
        options.publish('agent_status', {
          agentId: event.agentId,
          status: event.status,
          usage: event.usage,
          ...(event.model ? { model: event.model } : {})
        })
        break
      case 'agent_review':
        options.publish('agent_review', {
          agentId: event.agentId,
          role: event.role,
          model: event.model,
          accepted: event.accepted,
          score: event.score,
          taskTag: event.taskTag,
          lesson: event.lesson
        })
        break
      case 'stall_alert':
        options.publish('stall_alert', { agentId: event.agentId, role: event.role, reasons: event.reasons })
        break
      case 'intervention':
        options.publish('intervention', {
          agentId: event.agentId,
          role: event.role,
          mode: event.mode,
          summary: event.summary,
          ...(event.model ? { model: event.model } : {})
        })
        break
      case 'team_message':
        options.publish('team_message', { message: event.message })
        break
      case 'context_compacting':
        options.publish('context_compacting', { agentId: event.agentId, percent: event.percent })
        break
      case 'context_compacted':
        options.publish('context_compacted', {
          agentId: event.agentId,
          before: event.before,
          after: event.after,
          window: event.window
        })
        break
    }
  }

  try {
    let simulating = Boolean(options.life)
    const result = await session.run({
      text: options.text,
      webChat: true,
      onLifeStart: identity => {
        simulating = true
        options.publish('life_start', identity)
      },
      life: options.life,
      ...(options.effort !== undefined ? { effort: options.effort } : {}),
      signal: run.controller.signal,
      onEvent
    })
    options.publish('run_end', {
      status: 'done',
      usage: result.usage,
      truncated: result.truncated
    })
    if (!simulating && generation && result.conversationId === options.context) {
      try {
        options.computerSync.record(result.conversationId, generation, options.text, result.text, await editedFiles.names(workspace))
      } catch {
        process.stderr.write('手机绑定变更或队列写入失败，本轮未同步。\n')
      }
    }
  } catch (error) {
    options.publish('run_end', {
      status: run.controller.signal.aborted ? 'aborted' : 'error',
      ...(error instanceof Error && !run.controller.signal.aborted
        ? { message: error.message, ...upstreamDetail(error) }
        : {})
    })
  } finally {
    if (!options.life) options.recordWorkspace()
    options.rejectPendingApprovals()
    options.clearActive()
    for (const subscriber of run.subscribers) {
      if (!subscriber.writableEnded) subscriber.end()
    }
  }
}

/** LLM 适配层的错误可能带上游返回的错误正文，供界面展示。 */
function upstreamDetail(error: Error): { detail?: string } {
  const detail = (error as { detail?: unknown }).detail
  return typeof detail === 'string' ? { detail } : {}
}

async function listDirectories(input: string, current: string): Promise<Record<string, unknown>> {
  try {
    const canonical = await realpath(path.resolve(current, input))
    const info = await stat(canonical)
    if (!info.isDirectory()) throw new HttpError(400, '选择的路径不是目录')
    const children = await readdir(canonical, { withFileTypes: true })
    const directories = children
      .filter(child => child.isDirectory() && !child.isSymbolicLink() && !isPrivateDirectory(child.name))
      .sort((left, right) => left.name.localeCompare(right.name))
      .slice(0, 200)
      .map(child => ({ name: child.name, path: path.join(canonical, child.name) }))
    const parent = path.dirname(canonical)
    return {
      path: canonical,
      parent: parent === canonical ? null : parent,
      directories
    }
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(400, '目录不存在或不可读')
  }
}

function isPrivateDirectory(name: string): boolean {
  return new Set(['.git', '.ssh', '.aws', '.gnupg']).has(name.toLowerCase())
}

/** 模型名 → 品牌 logo；本机没有对应文件时只给品牌名、不给地址。 */
export interface ResolvedLogo {
  brand: string | null
  url: string | null
  /** 图标在头像里的大小、位置与深浅；没有图标时为默认值。 */
  fit: LogoFit
}

/** 各图标文件的大小与深浅，读到后按「目录 + 文件名」缓存；图标文件更换后重启生效。 */
const logoFits = new Map<string, LogoFit>()

/** 读出图标文件并算出它在头像里的大小与深浅；读不到或格式不支持时用默认值。 */
async function logoFit(logoDirectory: string, file: string): Promise<LogoFit> {
  const key = path.join(logoDirectory, `${file}.png`)
  const cached = logoFits.get(key)
  if (cached) return cached
  let fit = DEFAULT_LOGO_FIT
  try {
    fit = fitLogo(await readFile(key))
  } catch {
    // 文件读不了：按默认比例显示
  }
  logoFits.set(key, fit)
  return fit
}

/** 主管模型的 logo，带该图标的缩放比例。 */
async function leadLogo(
  model: string,
  present: Set<string>,
  logoDirectory: string
): Promise<ResolvedLogo> {
  const matched = matchLogo(model)
  const fit = matched ? await logoFit(logoDirectory, matched.file) : DEFAULT_LOGO_FIT
  return resolveLogo(model, present, fit)
}

function resolveLogo(model: string, present: Set<string>, fit: LogoFit = DEFAULT_LOGO_FIT): ResolvedLogo {
  const logo = matchLogo(model)
  if (!logo) return { brand: null, url: null, fit: DEFAULT_LOGO_FIT }
  return {
    brand: logo.brand,
    url: present.has(logo.file) ? `/api/model-logos/${logo.file}.png` : null,
    fit
  }
}

function historyConversation(conversation: Conversation): Record<string, unknown> {
  return {
    id: conversation.id,
    title: conversation.title,
    desc: conversation.desc,
    workspace: conversation.workspace,
    status: conversation.status,
    created_at: conversation.createdAt,
    last_message_at: conversation.lastMessageAt,
    source: conversation.source,
    summarized_at: conversation.summarizedAt
  }
}

function parseEffort(value: unknown): AgentRunOptions['effort'] {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || !EFFORTS.has(value)) {
    throw new HttpError(400, 'effort 必须是 low、medium、high、xhigh 或 max')
  }
  return value as NonNullable<AgentRunOptions['effort']>
}

function integerParam(
  url: URL,
  name: string,
  fallback: number,
  minimum: number,
  maximum: number
): number {
  const raw = url.searchParams.get(name)
  if (raw === null) return fallback
  if (!/^\d+$/u.test(raw)) throw new HttpError(400, `${name} 参数无效`)
  const value = Number(raw)
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new HttpError(400, `${name} 参数无效`)
  }
  return value
}

function writeEvent(response: ServerResponse, event: string, data: unknown): void {
  if (!response.writableEnded) {
    response.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
  }
}

async function readJson(request: IncomingMessage): Promise<Record<string, unknown>> {
  if (!(request.headers['content-type'] ?? '').toLowerCase().includes('application/json')) {
    throw new HttpError(415, '请求必须使用 application/json')
  }
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of request) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string)
    size += buffer.length
    if (size > MAX_BODY_BYTES) throw new HttpError(413, '请求体过大')
    chunks.push(buffer)
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
    if (typeof value !== 'object' || value === null || Array.isArray(value)) {
      throw new HttpError(400, 'JSON 请求体必须是对象')
    }
    return value as Record<string, unknown>
  } catch (error) {
    if (error instanceof HttpError) throw error
    throw new HttpError(400, 'JSON 请求体无效')
  }
}

function sendJson(response: ServerResponse, status: number, data: unknown): void {
  const body = JSON.stringify(data)
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store'
  })
  response.end(body)
}

async function serveStatic(
  request: IncomingMessage,
  response: ServerResponse,
  root: string,
  pathname: string
): Promise<void> {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    throw new HttpError(405, '静态资源仅支持 GET/HEAD')
  }
  let decoded: string
  try {
    decoded = decodeURIComponent(pathname)
  } catch {
    throw new HttpError(400, '资源路径无效')
  }
  const relative = decoded === '/' ? 'index.html' : decoded.replace(/^\/+/, '')
  const filename = path.resolve(root, relative)
  const relation = path.relative(root, filename)
  if (relation === '..' || relation.startsWith(`..${path.sep}`) || path.isAbsolute(relation)) {
    throw new HttpError(403, '资源路径越界')
  }

  let info
  try {
    info = await stat(filename)
  } catch {
    throw new HttpError(404, '页面或资源不存在，请先构建 UI')
  }
  if (!info.isFile()) throw new HttpError(404, '资源不存在')

  response.writeHead(200, {
    'Content-Type': contentType(filename),
    'Content-Length': info.size,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff'
  })
  if (request.method === 'HEAD') {
    response.end()
  } else {
    createReadStream(filename).pipe(response)
  }
}

function contentType(filename: string): string {
  const extension = path.extname(filename).toLowerCase()
  return {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2'
  }[extension] ?? 'application/octet-stream'
}
