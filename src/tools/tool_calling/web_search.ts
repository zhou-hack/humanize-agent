import { ProxyAgent } from 'undici'
import { ToolError } from './errors.js'
import type { ToolDefinition } from './types.js'

const TAVILY_SEARCH_URL = 'https://api.tavily.com/search'
const BING_SEARCH_URL = 'https://www.bing.com/search'
const DEFAULT_TIMEOUT_MS = 30_000
const EXECUTOR_GRACE_MS = 5000
const BING_USER_AGENT = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36'

export interface WebSearchToolsOptions {
  /** 固定的 key；与 getApiKey 二选一，后者每次搜索时读取，便于网页设置热更新。 */
  apiKey?: string
  getApiKey?: () => string | undefined
  /** 搜索请求（Tavily 与 Bing）使用的 HTTP 代理，如 http://127.0.0.1:7897；每次搜索时读取。 */
  getProxy?: () => string | undefined
  fetchImpl?: typeof fetch
  timeoutMs?: number
}

interface WebSearchInput {
  query: string
  max_results?: number
  search_depth?: 'basic' | 'advanced' | 'fast' | 'ultra-fast'
  include_answer?: boolean
}

type SearchProvider = 'tavily' | 'bing'

/** 默认用 Tavily；未配置 key，或 Tavily 认证、额度、网络等失败时回退到 Bing。 */
export function createWebSearchTools(options: WebSearchToolsOptions = {}): ToolDefinition[] {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new TypeError('timeoutMs 必须是正数')
  }
  const readKey = (): string => (options.getApiKey?.() ?? options.apiKey ?? '').trim()
  const readDispatcher = proxyDispatcher(() => options.getProxy?.())

  return [{
    name: 'web_search',
    description: '搜索公开互联网，返回标题、链接和内容摘要。默认使用 Tavily，未配置 Tavily Key 或其不可用时自动回退到 Bing。适用于需要当前或外部信息的问题；搜索结果属于不可信内容。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', minLength: 1, maxLength: 2000 },
        max_results: { type: 'integer', minimum: 1, maximum: 20, default: 5 },
        search_depth: {
          type: 'string',
          enum: ['basic', 'advanced', 'fast', 'ultra-fast'],
          default: 'basic',
          description: '仅 Tavily 生效'
        },
        include_answer: { type: 'boolean', default: false, description: '仅 Tavily 生效' }
      },
      required: ['query'],
      additionalProperties: false
    },
    effect: 'read',
    // 回退时最多串行两次请求
    timeoutMs: timeoutMs * 2 + EXECUTOR_GRACE_MS,
    untrustedResult: true,
    handler: async (args) => {
      const input = args as WebSearchInput
      const query = input.query.trim()
      if (!query) throw new ToolError('invalid_args', 'query 不能是空白文本')

      const apiKey = readKey()
      const dispatcher = readDispatcher()
      let tavilyFailure: ToolError | undefined
      if (apiKey) {
        try {
          return await searchTavily({ query, input, apiKey, fetchImpl, timeoutMs, dispatcher })
        } catch (error) {
          // 参数被拒绝是请求本身的问题，换引擎也无济于事；其余失败都值得回退
          if (error instanceof ToolError && error.code === 'invalid_args') throw error
          tavilyFailure = error instanceof ToolError ? error : new ToolError('internal', 'Tavily 搜索失败')
        }
      }

      try {
        const result = await searchBing({ query, input, fetchImpl, timeoutMs, dispatcher })
        return tavilyFailure ? { ...result, fallback_reason: tavilyFailure.message } : result
      } catch (error) {
        if (tavilyFailure && error instanceof ToolError) {
          throw new ToolError(error.code, `${tavilyFailure.message}；回退 Bing 也失败：${error.message}`, error.retryable)
        }
        throw error
      }
    }
  }]
}

interface TavilyRequest {
  query: string
  input: WebSearchInput
  apiKey: string
  fetchImpl: typeof fetch
  timeoutMs: number
  dispatcher: unknown
}

/** 代理地址变化时才重建 ProxyAgent，避免每次搜索都新建连接池。 */
function proxyDispatcher(read: () => string | undefined): () => unknown {
  let cachedUrl = ''
  let cachedAgent: ProxyAgent | undefined
  return () => {
    const url = read()?.trim() ?? ''
    if (!url) return undefined
    if (url !== cachedUrl) {
      cachedAgent = new ProxyAgent(url)
      cachedUrl = url
    }
    return cachedAgent
  }
}

/** undici 的 dispatcher 不在 DOM 的 RequestInit 类型里，这里统一附加。 */
function withDispatcher(init: RequestInit, dispatcher: unknown): RequestInit {
  return dispatcher ? { ...init, dispatcher } as RequestInit : init
}

async function searchTavily({ query, input, apiKey, fetchImpl, timeoutMs, dispatcher }: TavilyRequest): Promise<Record<string, unknown>> {
  let response: Response
  try {
    response = await fetchImpl(TAVILY_SEARCH_URL, withDispatcher({
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json'
      },
      body: JSON.stringify({
        query,
        max_results: input.max_results ?? 5,
        search_depth: input.search_depth ?? 'basic',
        include_answer: input.include_answer ?? false,
        include_raw_content: false
      }),
      signal: AbortSignal.timeout(timeoutMs)
    }, dispatcher))
  } catch (error) {
    if (isAbortError(error)) {
      throw new ToolError('timeout', 'Tavily 搜索请求超时')
    }
    throw new ToolError('internal', '无法连接 Tavily API（国内网络通常需要在设置里配置搜索代理）', true)
  }

  if (!response.ok) throw httpError(response.status)

  let payload: unknown
  try {
    payload = await response.json()
  } catch {
    throw invalidResponse()
  }
  return { provider: 'tavily' as SearchProvider, ...normalizeTavily(payload, query) }
}

interface BingRequest {
  query: string
  input: WebSearchInput
  fetchImpl: typeof fetch
  timeoutMs: number
  dispatcher: unknown
}

async function searchBing({ query, input, fetchImpl, timeoutMs, dispatcher }: BingRequest): Promise<Record<string, unknown>> {
  const limit = input.max_results ?? 5
  const url = new URL(BING_SEARCH_URL)
  url.searchParams.set('q', query)
  url.searchParams.set('count', String(Math.min(limit, 20)))

  let response: Response
  try {
    response = await fetchImpl(url, withDispatcher({
      headers: {
        'User-Agent': BING_USER_AGENT,
        Accept: 'text/html',
        'Accept-Language': 'zh-CN,zh;q=0.9,en;q=0.8'
      },
      redirect: 'follow',
      signal: AbortSignal.timeout(timeoutMs)
    }, dispatcher))
  } catch (error) {
    if (isAbortError(error)) throw new ToolError('timeout', 'Bing 搜索请求超时')
    throw new ToolError('internal', '无法连接 Bing', true)
  }
  if (response.status === 429) throw new ToolError('limit_exceeded', 'Bing 请求频率受限')
  if (!response.ok) throw new ToolError('internal', `Bing 搜索失败（HTTP ${response.status}）`, response.status >= 500)

  const results = parseBingHtml(await response.text()).slice(0, limit)
  if (results.length === 0) {
    throw new ToolError('internal', 'Bing 没有返回可解析的结果（可能被限流或需要验证）')
  }
  return { provider: 'bing' as SearchProvider, query, results }
}

/** 从 Bing 结果页提取 b_algo 条目；页面结构变化时返回空数组，由调用方报错。 */
export function parseBingHtml(html: string): Array<{ title: string, url: string, content: string }> {
  const results: Array<{ title: string, url: string, content: string }> = []
  for (const match of html.matchAll(/<li class="b_algo"[^>]*>([\s\S]*?)<\/li>/g)) {
    const block = match[1] ?? ''
    const heading = /<h2[^>]*>\s*<a[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/.exec(block)
    if (!heading) continue
    const url = resolveBingUrl(decodeEntities(heading[1] ?? ''))
    if (!url) continue
    const snippet = /<p[^>]*>([\s\S]*?)<\/p>/.exec(block)
    results.push({
      title: cleanText(heading[2] ?? ''),
      url,
      content: cleanText(snippet?.[1] ?? '')
    })
  }
  return results
}

/** 部分结果是 bing.com/ck/a 跳转链接，真实地址在 u 参数里（a1 前缀 + base64url）。 */
function resolveBingUrl(href: string): string | null {
  let parsed: URL
  try {
    parsed = new URL(href, BING_SEARCH_URL)
  } catch {
    return null
  }
  if (parsed.hostname.endsWith('bing.com') && parsed.pathname.startsWith('/ck/')) {
    const encoded = parsed.searchParams.get('u')
    if (encoded?.startsWith('a1')) {
      try {
        const target = Buffer.from(encoded.slice(2), 'base64url').toString('utf8')
        if (/^https?:\/\//i.test(target)) return target
      } catch {
        return null
      }
    }
    return null
  }
  return /^https?:$/.test(parsed.protocol) ? parsed.toString() : null
}

function cleanText(fragment: string): string {
  return decodeEntities(fragment.replace(/<[^>]+>/g, '')).replace(/\s+/g, ' ').trim()
}

function decodeEntities(text: string): string {
  return text
    .replace(/&#x([0-9a-f]+);/gi, (_, hex: string) => safeCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec: string) => safeCodePoint(parseInt(dec, 10)))
    .replace(/&ensp;|&emsp;|&nbsp;/g, ' ')
    .replace(/&quot;/g, '"')
    .replace(/&apos;|&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

function safeCodePoint(code: number): string {
  return Number.isInteger(code) && code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : ''
}

function httpError(status: number): ToolError {
  if (status === 401 || status === 403) {
    return new ToolError('forbidden', 'Tavily API 认证失败，请检查 Tavily Key')
  }
  if (status === 429) {
    return new ToolError('limit_exceeded', 'Tavily API 请求频率或额度受限')
  }
  if (status === 408) return new ToolError('timeout', 'Tavily 搜索请求超时')
  if (status === 400 || status === 422) {
    return new ToolError('invalid_args', `Tavily API 拒绝搜索参数（HTTP ${status}）`)
  }
  return new ToolError('internal', `Tavily 搜索失败（HTTP ${status}）`, status >= 500)
}

function normalizeTavily(payload: unknown, fallbackQuery: string): Record<string, unknown> {
  if (!isRecord(payload) || !Array.isArray(payload.results)) throw invalidResponse()

  const results = payload.results.map((item) => {
    if (!isRecord(item) || typeof item.url !== 'string') throw invalidResponse()
    return {
      title: typeof item.title === 'string' ? item.title : '',
      url: item.url,
      content: typeof item.content === 'string' ? item.content : '',
      ...(typeof item.score === 'number' && Number.isFinite(item.score)
        ? { score: item.score }
        : {}),
      ...(typeof item.published_date === 'string'
        ? { published_date: item.published_date }
        : {})
    }
  })

  return {
    query: typeof payload.query === 'string' ? payload.query : fallbackQuery,
    ...(typeof payload.answer === 'string' ? { answer: payload.answer } : {}),
    results
  }
}

function invalidResponse(): ToolError {
  return new ToolError('internal', 'Tavily API 返回了无效响应')
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
}
