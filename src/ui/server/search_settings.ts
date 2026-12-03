import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { SettingsError } from './llm_settings.js'

export const DEFAULT_SEARCH_SETTINGS_PATH = resolve(process.cwd(), 'src/data/search-settings.json')

export interface SearchSettingsView {
  /** 当前 Key 的来源：网页保存、环境变量，或未配置（此时只用 Bing）。 */
  source: 'file' | 'env' | 'none'
  /** 只回传末 4 位，完整 Key 永远不离开服务端。 */
  tavilyKeyHint: string | null
  /** 搜索代理地址，空串表示直连。 */
  proxy: string
}

/** 网页保存的 Tavily Key 优先于环境变量；每次搜索都读取最新值，保存后无需重启。 */
export class SearchConfig {
  private fileKey = ''
  private envKey = ''
  private proxy = ''
  private envProxy = ''

  constructor(private readonly path: string = DEFAULT_SEARCH_SETTINGS_PATH) {}

  async initialize(env: NodeJS.ProcessEnv, onWarning?: (message: string) => void): Promise<void> {
    this.envKey = env.TAVILY_API_KEY?.trim() ?? ''
    this.envProxy = env.WEB_SEARCH_PROXY?.trim() ?? ''
    try {
      const raw = await readFile(this.path, 'utf8')
      const parsed = JSON.parse(raw) as Record<string, unknown>
      this.fileKey = typeof parsed.tavilyApiKey === 'string' ? parsed.tavilyApiKey.trim() : ''
      this.proxy = typeof parsed.proxy === 'string' ? parsed.proxy.trim() : ''
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') onWarning?.('搜索配置文件无效，已忽略')
    }
  }

  getTavilyKey(): string {
    return this.fileKey || this.envKey
  }

  /** 网页保存的代理优先于环境变量 WEB_SEARCH_PROXY。 */
  getProxy(): string {
    return this.proxy || this.envProxy
  }

  view(): SearchSettingsView {
    const key = this.getTavilyKey()
    return {
      source: this.fileKey ? 'file' : this.envKey ? 'env' : 'none',
      tavilyKeyHint: key ? (key.length > 4 ? `••••${key.slice(-4)}` : '••••') : null,
      proxy: this.getProxy()
    }
  }

  /**
   * 字段缺省表示不改。tavilyApiKey 传空串清除网页保存的 Key（回落到环境变量或 Bing）；
   * proxy 传空串表示直连（环境变量 WEB_SEARCH_PROXY 仍会生效）。
   */
  async update(body: Record<string, unknown>): Promise<SearchSettingsView> {
    let key = this.fileKey
    let proxy = this.proxy
    if (body.tavilyApiKey !== undefined) {
      if (typeof body.tavilyApiKey !== 'string') throw new SettingsError('Tavily Key 必须是字符串')
      key = body.tavilyApiKey.trim()
      if (key.length > 500 || /\s/.test(key)) throw new SettingsError('Tavily Key 格式无效')
    }
    if (body.proxy !== undefined) {
      if (typeof body.proxy !== 'string') throw new SettingsError('代理地址必须是字符串')
      proxy = body.proxy.trim()
      if (proxy) assertProxyUrl(proxy)
    }
    if (key === this.fileKey && proxy === this.proxy) return this.view()
    await this.writeFile(key, proxy)
    this.fileKey = key
    this.proxy = proxy
    return this.view()
  }

  private async writeFile(key: string, proxy: string): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true })
    const temp = `${this.path}.tmp`
    await writeFile(temp, JSON.stringify({ tavilyApiKey: key, proxy }, null, 2), { encoding: 'utf8', mode: 0o600 })
    await rename(temp, this.path)
    await chmod(this.path, 0o600).catch(() => undefined)
  }
}

function assertProxyUrl(value: string): void {
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw new SettingsError('代理地址不是有效的网址，例如 http://127.0.0.1:7897')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new SettingsError('代理只支持 http 或 https 协议（例如 http://127.0.0.1:7897）')
  }
}
