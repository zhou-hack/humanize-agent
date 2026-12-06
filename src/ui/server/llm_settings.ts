import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { createAnthropicClient, createOpenAIClient } from '../../llm/index.js'
import type { LlmClient, SwitchableLlmClient } from '../../llm/index.js'
import { probeClient, type ProbeResult } from './llm_probe.js'

export const DEFAULT_LLM_SETTINGS_PATH = resolve(process.cwd(), 'src/data/llm-settings.json')

export type LlmProvider = 'anthropic' | 'openai'
export type LlmApiMode = 'responses' | 'chat_completions'

export interface LlmSettings {
  provider: LlmProvider
  model: string
  baseUrl: string
  apiKey: string
  apiMode: LlmApiMode
  /** null 表示不限制输出长度。 */
  maxTokens: number | null
  /** 模型上下文窗口（token），用量达 95% 时自动压缩较早的对话。 */
  contextTokens: number
}

export interface LlmSettingsView {
  configured: boolean
  source: 'file' | 'env' | 'none'
  provider: LlmProvider
  model: string
  baseUrl: string
  apiMode: LlmApiMode
  maxTokens: number | null
  contextTokens: number
  /** 只回传末 4 位，完整 Key 永远不离开服务端。 */
  apiKeyHint: string | null
}

export class SettingsError extends Error {}

export const DEFAULT_CONTEXT_TOKENS = 272_000
const DEFAULT_MAX_TOKENS = 4096
const MAX_TOKENS_LIMIT = 1_000_000
const CONTEXT_TOKENS_MIN = 8_000
const CONTEXT_TOKENS_MAX = 10_000_000

export function buildClient(settings: LlmSettings): LlmClient {
  // 显式传入全部字段，避免回退到环境变量造成混用。
  if (settings.provider === 'anthropic') {
    return createAnthropicClient({
      envPath: false,
      apiKey: settings.apiKey,
      baseURL: settings.baseUrl,
      model: settings.model,
      maxTokens: settings.maxTokens
    })
  }
  return createOpenAIClient({
    envPath: false,
    apiKey: settings.apiKey,
    baseURL: settings.baseUrl,
    model: settings.model,
    maxTokens: settings.maxTokens,
    apiMode: settings.apiMode
  })
}

export function settingsFromEnv(env: NodeJS.ProcessEnv): LlmSettings | null {
  const provider = env.LLM_PROVIDER === 'openai' ? 'openai' : 'anthropic'
  const prefix = provider === 'openai' ? 'OPENAI' : 'ANTHROPIC'
  const model = env[`${prefix}_MODEL`]
  const apiKey = env[`${prefix}_API_KEY`]
  if (!model || !apiKey) return null
  const maxTokens = Number(env[`${prefix}_MAX_TOKENS`] ?? DEFAULT_MAX_TOKENS)
  const contextTokens = Number(env.LLM_CONTEXT_TOKENS ?? DEFAULT_CONTEXT_TOKENS)
  return {
    provider,
    model,
    apiKey,
    baseUrl: env[`${prefix}_BASE_URL`] ?? '',
    apiMode: env.OPENAI_API_MODE === 'chat_completions' ? 'chat_completions' : 'responses',
    maxTokens: Number.isInteger(maxTokens) && maxTokens > 0 ? maxTokens : DEFAULT_MAX_TOKENS,
    contextTokens: Number.isInteger(contextTokens) && contextTokens >= CONTEXT_TOKENS_MIN
      ? contextTokens
      : DEFAULT_CONTEXT_TOKENS
  }
}

/** 校验设置面板提交的内容；apiKey 留空表示沿用已保存的 Key。 */
export function parseSettingsUpdate(body: Record<string, unknown>, existing: LlmSettings | null): LlmSettings {
  const provider = body.provider
  if (provider !== 'anthropic' && provider !== 'openai') {
    throw new SettingsError('协议必须是 anthropic 或 openai')
  }
  const model = typeof body.model === 'string' ? body.model.trim() : ''
  if (!model || model.length > 200) throw new SettingsError('模型名需为 1-200 个字符')

  const baseUrl = typeof body.baseUrl === 'string' ? body.baseUrl.trim() : ''
  if (baseUrl) {
    let parsed: URL
    try {
      parsed = new URL(baseUrl)
    } catch {
      throw new SettingsError('Base URL 不是有效的网址')
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new SettingsError('Base URL 只支持 http 或 https')
    }
  }

  const submittedKey = typeof body.apiKey === 'string' ? body.apiKey.trim() : ''
  const reusable = existing?.provider === provider ? existing.apiKey : ''
  const apiKey = submittedKey || reusable
  if (!apiKey) throw new SettingsError('请填写 API Key（切换协议后需要重新填写）')

  const apiMode = body.apiMode === 'chat_completions' ? 'chat_completions' : 'responses'
  // null 或 'unlimited' 表示不限制输出长度；缺省沿用默认值。
  let maxTokens: number | null
  if (body.maxTokens === null || body.maxTokens === 'unlimited') {
    maxTokens = null
  } else {
    maxTokens = body.maxTokens === undefined || body.maxTokens === '' ? DEFAULT_MAX_TOKENS : Number(body.maxTokens)
    if (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > MAX_TOKENS_LIMIT) {
      throw new SettingsError(`最大输出 token 需为 1-${MAX_TOKENS_LIMIT} 的整数，或选择不限制`)
    }
  }
  const contextTokens = body.contextTokens === undefined || body.contextTokens === ''
    ? DEFAULT_CONTEXT_TOKENS
    : Number(body.contextTokens)
  if (!Number.isInteger(contextTokens) || contextTokens < CONTEXT_TOKENS_MIN || contextTokens > CONTEXT_TOKENS_MAX) {
    throw new SettingsError(`上下文长度需为 ${CONTEXT_TOKENS_MIN}-${CONTEXT_TOKENS_MAX} 的整数 token`)
  }
  return { provider, model, baseUrl, apiKey, apiMode, maxTokens, contextTokens }
}

export function toView(settings: LlmSettings | null, source: LlmSettingsView['source']): LlmSettingsView {
  if (!settings) {
    return {
      configured: false, source: 'none', provider: 'anthropic', model: '', baseUrl: '',
      apiMode: 'responses', maxTokens: DEFAULT_MAX_TOKENS, contextTokens: DEFAULT_CONTEXT_TOKENS, apiKeyHint: null
    }
  }
  return {
    configured: true,
    source,
    provider: settings.provider,
    model: settings.model,
    baseUrl: settings.baseUrl,
    apiMode: settings.apiMode,
    maxTokens: settings.maxTokens,
    contextTokens: settings.contextTokens,
    apiKeyHint: settings.apiKey.length > 4 ? `••••${settings.apiKey.slice(-4)}` : '••••'
  }
}

/** 读取本机保存的单模型配置；文件不存在或格式无效时返回 null。 */
export async function readSettingsFile(
  path: string = DEFAULT_LLM_SETTINGS_PATH,
  onWarning?: (message: string) => void
): Promise<LlmSettings | null> {
  let raw: string
  try {
    raw = await readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    onWarning?.('无法读取模型配置文件，已忽略')
    return null
  }
  try {
    return parseSettingsUpdate(JSON.parse(raw) as Record<string, unknown>, null)
  } catch {
    onWarning?.('模型配置文件格式无效，已忽略')
    return null
  }
}

/** 持久化到本机 JSON 并在运行期热切换 LLM 客户端。 */
export class LlmConfig {
  private settings: LlmSettings | null = null
  private source: LlmSettingsView['source'] = 'none'

  constructor(
    private readonly llm: SwitchableLlmClient,
    private readonly path: string = DEFAULT_LLM_SETTINGS_PATH
  ) {}

  /** 文件优先于环境变量；配置无效时保持未配置，让用户在界面中修正。 */
  async initialize(env: NodeJS.ProcessEnv, onWarning?: (message: string) => void): Promise<void> {
    const fromFile = await this.readFile(onWarning)
    const candidate = fromFile ?? settingsFromEnv(env)
    if (!candidate) return
    try {
      this.llm.set(buildClient(candidate))
      this.settings = candidate
      this.source = fromFile ? 'file' : 'env'
    } catch (error) {
      onWarning?.(`模型配置无效：${error instanceof Error ? error.message : '未知错误'}`)
    }
  }

  view(): LlmSettingsView {
    return toView(this.settings, this.source)
  }

  /** 当前上下文窗口（token），供 Agent 在每次运行时读取。 */
  contextTokens(): number {
    return this.settings?.contextTokens ?? DEFAULT_CONTEXT_TOKENS
  }

  /** 用提交的配置（不落盘、不切换当前客户端）发一条极小请求，检查是否可用；API Key 留空沿用已保存的。 */
  async probe(body: Record<string, unknown>): Promise<ProbeResult> {
    const candidate = parseSettingsUpdate(body, this.settings)
    let client: LlmClient
    try {
      client = buildClient(candidate)
    } catch (error) {
      throw new SettingsError(error instanceof Error ? error.message : '模型配置无效')
    }
    return probeClient(client)
  }

  async update(body: Record<string, unknown>): Promise<LlmSettingsView> {
    const next = parseSettingsUpdate(body, this.settings)
    let client: LlmClient
    try {
      client = buildClient(next)
    } catch (error) {
      throw new SettingsError(error instanceof Error ? error.message : '模型配置无效')
    }
    await this.writeFile(next)
    this.llm.set(client)
    this.settings = next
    this.source = 'file'
    return this.view()
  }

  private readFile(onWarning?: (message: string) => void): Promise<LlmSettings | null> {
    return readSettingsFile(this.path, onWarning)
  }

  private async writeFile(settings: LlmSettings): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true })
    const temp = `${this.path}.tmp`
    await writeFile(temp, JSON.stringify(settings, null, 2), { encoding: 'utf8', mode: 0o600 })
    await rename(temp, this.path)
    await chmod(this.path, 0o600).catch(() => undefined)
  }
}
