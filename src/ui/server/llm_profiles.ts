import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { createAnthropicClient, createOpenAIClient, withModel } from '../../llm/index.js'
import type { LlmClient } from '../../llm/index.js'
import type { ModelInfo } from '../../team/types.js'
import { probeClient, type ProbeResult } from './llm_probe.js'
import {
  DEFAULT_LLM_SETTINGS_PATH,
  SettingsError,
  parseSettingsUpdate,
  readSettingsFile,
  settingsFromEnv,
  toView
} from './llm_settings.js'
import type { LlmApiMode, LlmProvider, LlmSettings, LlmSettingsView } from './llm_settings.js'

export const DEFAULT_LLM_PROFILES_PATH = resolve(process.cwd(), 'src/data/llm-profiles.json')

export const MAX_PROFILES = 20
const MAX_PROFILE_ID_LENGTH = 40
const MAX_NOTES_LENGTH = 500
const ID_PATTERN = /^[a-z0-9][a-z0-9-]*$/

/** 成员工具的档位；主管固定使用 strong 档。 */
export type ProfileTier = 'cheap' | 'standard' | 'strong'

/**
 * 一个模型档案：成员按模型名（model）选用。
 * 同一档案下换模型只需改 model，协议、Base URL、Key 与接口模式沿用。
 */
export interface ModelProfile {
  id: string
  label: string
  provider: LlmProvider
  model: string
  baseUrl: string
  apiKey: string
  apiMode: LlmApiMode
  /** null 表示不限制输出长度。 */
  maxTokens: number | null
  /** 模型上下文窗口（token），用量达 95% 时自动压缩较早的对话。 */
  contextTokens: number
  tier: ProfileTier
  /** 擅长什么，写给主管派活时参考。 */
  notes: string
  /** 每百万 token 的单价（美元），用于估算费用；null 表示没填。 */
  inputPrice: number | null
  outputPrice: number | null
}

export interface TeamSettings {
  leadProfile: string
  profiles: ModelProfile[]
  maxConcurrentWorkers: number
  maxWorkersPerTask: number
}

/** 不含 API Key 的档案视图；完整 Key 永远不离开服务端。 */
export interface ModelProfileView {
  id: string
  label: string
  provider: LlmProvider
  model: string
  baseUrl: string
  apiMode: LlmApiMode
  maxTokens: number | null
  contextTokens: number
  tier: ProfileTier
  notes: string
  inputPrice: number | null
  outputPrice: number | null
  apiKeyHint: string | null
}

export interface TeamSettingsView {
  configured: boolean
  leadProfile: string
  profiles: ModelProfileView[]
  maxConcurrentWorkers: number
  maxWorkersPerTask: number
  /** 成员可选的模型名（去重），不含已停用的档案。 */
  workerModels: string[]
}

export interface ProfileUpdate {
  id?: string
  label?: string
  provider?: LlmProvider
  model?: string
  baseUrl?: string
  apiKey?: string
  apiMode?: LlmApiMode
  maxTokens?: number | null
  contextTokens?: number
  tier?: ProfileTier
  notes?: string
  inputPrice?: number | null
  outputPrice?: number | null
}

export interface TeamSettingsUpdate {
  leadProfile?: string
  maxConcurrentWorkers?: number
  maxWorkersPerTask?: number
  profiles?: ProfileUpdate[]
}

const DEFAULT_MAX_TOKENS = 4096
const MAX_TOKENS_LIMIT = 1_000_000
const CONTEXT_TOKENS_MIN = 8_000
const CONTEXT_TOKENS_MAX = 10_000_000
const DEFAULT_CONTEXT_TOKENS = 272_000
const DEFAULT_TIER: ProfileTier = 'standard'
const DEFAULT_MAX_CONCURRENT_WORKERS = 3
const DEFAULT_MAX_WORKERS_PER_TASK = 6

/** 旧配置自动成为 id='lead'、tier='strong' 的档案；没有其它档案时等同单 Agent。 */
export function profileFromSettings(settings: LlmSettings): ModelProfile {
  return { id: 'lead', label: '主管', ...settings, tier: 'strong', notes: '', inputPrice: null, outputPrice: null }
}

export function settingsFromProfile(profile: ModelProfile): LlmSettings {
  return {
    provider: profile.provider,
    model: profile.model,
    baseUrl: profile.baseUrl,
    apiKey: profile.apiKey,
    apiMode: profile.apiMode,
    maxTokens: profile.maxTokens,
    contextTokens: profile.contextTokens
  }
}

export function buildProfileClient(profile: ModelProfile): LlmClient {
  // 显式传入全部字段，避免回退到环境变量造成混用。
  if (profile.provider === 'anthropic') {
    return createAnthropicClient({
      envPath: false,
      apiKey: profile.apiKey,
      baseURL: profile.baseUrl,
      model: profile.model,
      maxTokens: profile.maxTokens
    })
  }
  return createOpenAIClient({
    envPath: false,
    apiKey: profile.apiKey,
    baseURL: profile.baseUrl,
    model: profile.model,
    maxTokens: profile.maxTokens,
    apiMode: profile.apiMode
  })
}

function keyHint(apiKey: string): string | null {
  if (!apiKey) return null
  return apiKey.length > 4 ? `••••${apiKey.slice(-4)}` : '••••'
}

export function toProfileView(profile: ModelProfile): ModelProfileView {
  const { apiKey, ...rest } = profile
  return { ...rest, apiKeyHint: keyHint(apiKey) }
}

export function toTeamView(settings: TeamSettings | null): TeamSettingsView {
  if (!settings) {
    return {
      configured: false,
      leadProfile: 'lead',
      profiles: [],
      maxConcurrentWorkers: DEFAULT_MAX_CONCURRENT_WORKERS,
      maxWorkersPerTask: DEFAULT_MAX_WORKERS_PER_TASK,
      workerModels: []
    }
  }
  const lead = settings.profiles.find((profile) => profile.id === settings.leadProfile)
  return {
    configured: Boolean(lead),
    leadProfile: settings.leadProfile,
    profiles: settings.profiles.map(toProfileView),
    maxConcurrentWorkers: settings.maxConcurrentWorkers,
    maxWorkersPerTask: settings.maxWorkersPerTask,
    workerModels: workerModels(settings)
  }
}

/** 成员可选的模型名：主管档案之外的档案，去重后保持录入顺序。 */
export function workerModels(settings: TeamSettings): string[] {
  const models = new Set<string>()
  for (const profile of settings.profiles) {
    if (profile.id !== settings.leadProfile && profile.model) models.add(profile.model)
  }
  return [...models]
}

function text(value: unknown, field: string, max: number): string {
  if (typeof value !== 'string') throw new SettingsError(`${field} 必须是字符串`)
  const trimmed = value.trim()
  if (trimmed.length > max) throw new SettingsError(`${field} 不能超过 ${max} 个字符`)
  return trimmed
}

function integerInRange(value: unknown, field: string, min: number, max: number): number {
  if (!Number.isInteger(value) || (value as number) < min || (value as number) > max) {
    throw new SettingsError(`${field} 需为 ${min}-${max} 的整数`)
  }
  return value as number
}

function parseBaseUrl(value: unknown): string {
  const baseUrl = value === undefined ? '' : text(value, 'Base URL', 500)
  if (!baseUrl) return ''
  let parsed: URL
  try {
    parsed = new URL(baseUrl)
  } catch {
    throw new SettingsError('Base URL 不是有效的网址')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SettingsError('Base URL 只支持 http 或 https')
  }
  return baseUrl
}

function parseMaxTokens(value: unknown, fallback: number | null): number | null {
  if (value === undefined) return fallback
  if (value === null || value === 'unlimited') return null
  if (value === '') return DEFAULT_MAX_TOKENS
  return integerInRange(Number(value), '最大输出 token', 1, MAX_TOKENS_LIMIT)
}

function parseContextTokens(value: unknown, fallback: number): number {
  if (value === undefined || value === '') return fallback
  return integerInRange(Number(value), '上下文长度', CONTEXT_TOKENS_MIN, CONTEXT_TOKENS_MAX)
}

const PRICE_MAX = 100_000

/** 单价（美元 / 百万 token）：空值表示没填，其余需为 0-100000 的数。 */
function parsePrice(value: unknown, field: string, fallback: number | null): number | null {
  if (value === undefined) return fallback
  if (value === null || value === '') return null
  const price = Number(value)
  if (!Number.isFinite(price) || price < 0 || price > PRICE_MAX) {
    throw new SettingsError(`${field} 需为 0-${PRICE_MAX} 的数`)
  }
  return price
}

function parseTier(value: unknown, fallback: ProfileTier): ProfileTier {
  if (value === undefined) return fallback
  if (value !== 'cheap' && value !== 'standard' && value !== 'strong') {
    throw new SettingsError('档位必须是 cheap、standard 或 strong')
  }
  return value
}

function parseProvider(value: unknown, fallback: LlmProvider): LlmProvider {
  if (value === undefined) return fallback
  if (value !== 'anthropic' && value !== 'openai') {
    throw new SettingsError('协议必须是 anthropic 或 openai')
  }
  return value
}

function parseApiMode(value: unknown, fallback: LlmApiMode): LlmApiMode {
  if (value === undefined) return fallback
  if (value !== 'responses' && value !== 'chat_completions') {
    throw new SettingsError('接口模式必须是 responses 或 chat_completions')
  }
  return value
}

/** 校验提交的一个档案；existing 为 undefined 表示新增。apiKey 留空表示沿用已保存的 Key。 */
export function parseProfileUpdate(
  body: Record<string, unknown>,
  existing?: ModelProfile
): ModelProfile {
  const provider = parseProvider(body.provider, existing?.provider ?? 'anthropic')
  const id = existing?.id ?? text(body.id, '档案 id', MAX_PROFILE_ID_LENGTH)
  if (!ID_PATTERN.test(id)) {
    throw new SettingsError('档案 id 只能包含小写字母、数字和连字符，且以字母或数字开头')
  }
  const model = text(body.model ?? existing?.model, '模型名', 200)
  if (!model) throw new SettingsError('模型名不能为空')
  const label = body.label === undefined
    ? existing?.label || model
    : text(body.label, '显示名', 60) || model

  // 切换协议后原 Key 不再适用，必须重新填写。
  const reusable = existing && existing.provider === provider ? existing.apiKey : ''
  const submitted = body.apiKey === undefined ? '' : text(body.apiKey, 'API Key', 500)
  const apiKey = submitted || reusable
  if (!apiKey) throw new SettingsError('请填写 API Key（切换协议后需要重新填写）')

  return {
    id,
    label,
    provider,
    model,
    baseUrl: parseBaseUrl(body.baseUrl ?? existing?.baseUrl ?? ''),
    apiKey,
    apiMode: parseApiMode(body.apiMode, existing?.apiMode ?? 'responses'),
    maxTokens: parseMaxTokens(body.maxTokens, existing?.maxTokens ?? DEFAULT_MAX_TOKENS),
    contextTokens: parseContextTokens(body.contextTokens, existing?.contextTokens ?? DEFAULT_CONTEXT_TOKENS),
    tier: parseTier(body.tier, existing?.tier ?? DEFAULT_TIER),
    notes: body.notes === undefined ? existing?.notes ?? '' : text(body.notes, '能力描述', MAX_NOTES_LENGTH),
    inputPrice: parsePrice(body.inputPrice, '输入单价', existing?.inputPrice ?? null),
    outputPrice: parsePrice(body.outputPrice, '输出单价', existing?.outputPrice ?? null)
  }
}

function parsePositiveInt(value: unknown, field: string, fallback: number): number {
  if (value === undefined) return fallback
  return integerInRange(Number(value), field, 1, 20)
}

/** 校验提交的团队设置：已有档案按 id 合并，新增档案必须带 id。 */
export function parseTeamUpdate(body: Record<string, unknown>, existing: TeamSettings | null): TeamSettings {
  const current: TeamSettings = existing ?? {
    leadProfile: 'lead',
    profiles: [],
    maxConcurrentWorkers: DEFAULT_MAX_CONCURRENT_WORKERS,
    maxWorkersPerTask: DEFAULT_MAX_WORKERS_PER_TASK
  }
  const updates = body.profiles
  let profiles = current.profiles

  if (updates !== undefined) {
    if (!Array.isArray(updates)) throw new SettingsError('profiles 必须是数组')
    if (updates.length > MAX_PROFILES) throw new SettingsError(`档案数量不能超过 ${MAX_PROFILES} 个`)
    const byId = new Map(current.profiles.map((profile) => [profile.id, profile]))
    const next: ModelProfile[] = []
    const seen = new Set<string>()

    for (const raw of updates) {
      if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
        throw new SettingsError('每个档案必须是对象')
      }
      const item = raw as Record<string, unknown>
      const id = item.id === undefined ? '' : text(item.id, '档案 id', MAX_PROFILE_ID_LENGTH)
      const previous = id ? byId.get(id) : undefined
      if (id && !previous && !item.model) {
        throw new SettingsError(`档案 ${id} 不存在；新增档案请同时填写模型名`)
      }
      const profile = parseProfileUpdate(item, previous)
      if (seen.has(profile.id)) throw new SettingsError(`档案 id 重复：${profile.id}`)
      seen.add(profile.id)
      next.push(profile)
    }
    profiles = next
  }

  const leadProfile = body.leadProfile === undefined
    ? current.leadProfile
    : text(body.leadProfile, '主管档案', MAX_PROFILE_ID_LENGTH)
  if (!profiles.some((profile) => profile.id === leadProfile)) {
    throw new SettingsError('主管档案不存在')
  }

  return {
    leadProfile,
    profiles,
    maxConcurrentWorkers: parsePositiveInt(body.maxConcurrentWorkers, '最大并发成员', current.maxConcurrentWorkers),
    maxWorkersPerTask: parsePositiveInt(body.maxWorkersPerTask, '单任务最多成员', current.maxWorkersPerTask)
  }
}

interface StoredTeamSettings {
  leadProfile: string
  profiles: Array<Partial<ModelProfile> & { id: string }>
  maxConcurrentWorkers: number
  maxWorkersPerTask: number
}

/** 读取落盘的团队设置；缺失字段用默认值补齐，格式无效时返回 null。 */
export function parseStoredTeam(raw: unknown): TeamSettings | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null
  const value = raw as Record<string, unknown>
  if (!Array.isArray(value.profiles) || value.profiles.length === 0) return null

  const profiles: ModelProfile[] = []
  for (const item of value.profiles as unknown[]) {
    if (typeof item !== 'object' || item === null) return null
    try {
      profiles.push(parseProfileUpdate(item as Record<string, unknown>))
    } catch {
      return null
    }
  }
  const leadProfile = typeof value.leadProfile === 'string' ? value.leadProfile : 'lead'
  if (!profiles.some((profile) => profile.id === leadProfile)) return null

  const count = (input: unknown, fallback: number): number =>
    Number.isInteger(input) && (input as number) >= 1 && (input as number) <= 20 ? input as number : fallback
  return {
    leadProfile,
    profiles,
    maxConcurrentWorkers: count(value.maxConcurrentWorkers, DEFAULT_MAX_CONCURRENT_WORKERS),
    maxWorkersPerTask: count(value.maxWorkersPerTask, DEFAULT_MAX_WORKERS_PER_TASK)
  }
}

/**
 * 团队设置与模型档案的持久化。
 * 成员按模型名取客户端：先在非主管档案里找同名的模型，找不到就用主管档案的协议和 Key 换成该模型名。
 */
export class LlmProfiles {
  private settings: TeamSettings | null = null
  private source: LlmSettingsView['source'] = 'none'
  private readonly clients = new Map<string, LlmClient>()

  constructor(
    private readonly path: string = DEFAULT_LLM_PROFILES_PATH,
    private readonly legacyPath: string = DEFAULT_LLM_SETTINGS_PATH
  ) {}

  get current(): TeamSettings | null {
    return this.settings
  }

  view(): TeamSettingsView {
    return toTeamView(this.settings)
  }

  /**
   * 优先读档案文件；没有则迁移旧的单模型配置（旧文件优先于环境变量），
   * 两者都没有则保持未配置，让用户在界面里填写。
   */
  async initialize(env: NodeJS.ProcessEnv, onWarning?: (message: string) => void): Promise<void> {
    this.clients.clear()
    const stored = await this.readFile(onWarning)
    if (stored) {
      this.settings = stored
      this.source = 'file'
      return
    }
    const legacy = await readSettingsFile(this.legacyPath, onWarning)
    const fromEnv = legacy ?? settingsFromEnv(env)
    if (!fromEnv) return
    this.settings = {
      leadProfile: 'lead',
      profiles: [profileFromSettings(fromEnv)],
      maxConcurrentWorkers: DEFAULT_MAX_CONCURRENT_WORKERS,
      maxWorkersPerTask: DEFAULT_MAX_WORKERS_PER_TASK
    }
    this.source = legacy ? 'file' : 'env'
  }

  lead(): ModelProfile | null {
    if (!this.settings) return null
    return this.settings.profiles.find((profile) => profile.id === this.settings?.leadProfile) ?? null
  }

  /** 主管档案对应的 LlmSettings，供仍在用单模型接口的调用方（探测、命令审核）使用。 */
  leadSettings(): LlmSettings | null {
    const profile = this.lead()
    return profile ? settingsFromProfile(profile) : null
  }

  /** 主管档案的单模型设置视图，与旧的设置接口形状一致。 */
  leadView(): LlmSettingsView {
    return toView(this.leadSettings(), this.source)
  }

  /** 主管客户端；主管档案变更后调用方需要重新设置到运行期客户端上。 */
  buildLeadClient(): LlmClient | null {
    const profile = this.lead()
    return profile ? buildProfileClient(profile) : null
  }

  /** 全部档案（含主管）的摘要，供主管派活挑选；同名模型只留一条，主管档案优先。 */
  modelInfos(): ModelInfo[] {
    const settings = this.settings
    if (!settings) return []
    const byModel = new Map<string, ModelInfo>()
    const ordered = [...settings.profiles].sort(
      (a, b) => Number(b.id === settings.leadProfile) - Number(a.id === settings.leadProfile)
    )
    for (const profile of ordered) {
      if (!profile.model || byModel.has(profile.model)) continue
      byModel.set(profile.model, {
        model: profile.model,
        label: profile.label,
        vendor: profile.provider,
        tier: profile.tier,
        notes: profile.notes,
        inputPrice: profile.inputPrice,
        outputPrice: profile.outputPrice,
        lead: profile.id === settings.leadProfile
      })
    }
    return [...byModel.values()]
  }

  /** 主管档案的上下文窗口（token）。 */
  contextTokens(): number {
    return this.lead()?.contextTokens ?? DEFAULT_CONTEXT_TOKENS
  }

  /**
   * 按模型名取成员客户端。
   * 先找非主管档案里同名的模型；找不到则沿用主管的客户端，只替换模型名。
   * 客户端按档案 id（未单独配置的按模型名）缓存，保存设置后全部重建。
   */
  workerClient(model: string): LlmClient {
    const name = model.trim()
    if (!name) throw new SettingsError('成员必须指定模型名')
    const settings = this.settings
    if (!settings || !this.lead()) throw new SettingsError('尚未配置模型，请先在设置中填写')

    const profile = settings.profiles.find((item) => item.id !== settings.leadProfile && item.model === name)
    const key = profile ? `profile:${profile.id}` : `model:${name}`
    const cached = this.clients.get(key)
    if (cached) return cached

    const client = profile
      ? buildProfileClient(profile)
      : withModel(this.leadClient(), name)
    this.clients.set(key, client)
    return client
  }

  private leadClient(): LlmClient {
    const cached = this.clients.get('lead')
    if (cached) return cached
    const profile = this.lead()
    if (!profile) throw new SettingsError('尚未配置模型，请先在设置中填写')
    const client = buildProfileClient(profile)
    this.clients.set('lead', client)
    return client
  }

  /** 成员按模型名取上下文窗口；未知模型沿用主管档案的设置。 */
  workerContextTokens(model: string): number {
    const name = model.trim()
    const profile = this.settings?.profiles.find(
      (item) => item.id !== this.settings?.leadProfile && item.model === name
    )
    return profile?.contextTokens ?? this.contextTokens()
  }

  /**
   * 用提交的配置（不落盘）发一条极小请求，检查某个档案是否可用；apiKey 留空沿用已保存的。
   * 不传 id 时按主管档案探测，兼容单模型设置面板。
   */
  async probe(body: Record<string, unknown>): Promise<ProbeResult> {
    const id = typeof body.id === 'string' ? body.id.trim() : ''
    const existing = id
      ? this.settings?.profiles.find((profile) => profile.id === id)
      : this.lead() ?? undefined
    const candidate = parseProfileUpdate(body, existing)
    let client: LlmClient
    try {
      client = buildProfileClient(candidate)
    } catch (error) {
      throw new SettingsError(error instanceof Error ? error.message : '模型配置无效')
    }
    return probeClient(client)
  }

  /** 保存团队设置并落盘；可用性由设置面板的「测试连接」逐个检查，保存本身不发起请求。 */
  async update(body: Record<string, unknown>): Promise<TeamSettingsView> {
    await this.save(parseTeamUpdate(body, this.settings))
    return this.view()
  }

  /**
   * 兼容单模型设置接口：把提交内容应用到主管档案上，
   * 保留它的 id、显示名、档位与能力描述；尚未配置时创建 lead 档案。
   */
  async updateLead(body: Record<string, unknown>): Promise<LlmSettingsView> {
    const lead = this.lead()
    const next = parseSettingsUpdate(body, lead ? settingsFromProfile(lead) : null)
    const profile: ModelProfile = lead ? { ...lead, ...next } : profileFromSettings(next)
    const current = this.settings ?? {
      leadProfile: 'lead',
      profiles: [],
      maxConcurrentWorkers: DEFAULT_MAX_CONCURRENT_WORKERS,
      maxWorkersPerTask: DEFAULT_MAX_WORKERS_PER_TASK
    }
    const profiles = current.profiles.some((item) => item.id === current.leadProfile)
      ? current.profiles.map((item) => (item.id === current.leadProfile ? profile : item))
      : [...current.profiles, profile]
    await this.save({ ...current, profiles })
    return this.leadView()
  }

  private async save(next: TeamSettings): Promise<void> {
    await this.writeFile(next)
    this.settings = next
    this.source = 'file'
    // 协议、Key 或模型名可能变了：已缓存的客户端全部作废
    this.clients.clear()
  }

  private async readFile(onWarning?: (message: string) => void): Promise<TeamSettings | null> {
    let raw: string
    try {
      raw = await readFile(this.path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      onWarning?.('无法读取模型档案文件，已忽略')
      return null
    }
    try {
      const parsed = parseStoredTeam(JSON.parse(raw))
      if (!parsed) onWarning?.('模型档案文件格式无效，已忽略')
      return parsed
    } catch {
      onWarning?.('模型档案文件格式无效，已忽略')
      return null
    }
  }

  private async writeFile(settings: TeamSettings): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true })
    const temp = `${this.path}.tmp`
    await writeFile(temp, JSON.stringify(settings, null, 2), { encoding: 'utf8', mode: 0o600 })
    await rename(temp, this.path)
    await chmod(this.path, 0o600).catch(() => undefined)
  }
}
