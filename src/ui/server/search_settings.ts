import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { SettingsError } from './llm_settings.js'

export const DEFAULT_SEARCH_SETTINGS_PATH = resolve(process.cwd(), 'src/data/search-settings.json')

export interface SearchSettingsView {
  /** 当前 Key 的来源：网页保存、环境变量，或未配置（此时只用 Bing）。 */
  source: 'file' | 'env' | 'none'
  /** 只回传末 4 位，完整 Key 永远不离开服务端。 */
  tavilyKeyHint: string | null
}

/** 网页保存的 Tavily Key 优先于环境变量；每次搜索都读取最新值，保存后无需重启。 */
export class SearchConfig {
  private fileKey = ''
  private envKey = ''

  constructor(private readonly path: string = DEFAULT_SEARCH_SETTINGS_PATH) {}

  async initialize(env: NodeJS.ProcessEnv, onWarning?: (message: string) => void): Promise<void> {
    this.envKey = env.TAVILY_API_KEY?.trim() ?? ''
    try {
      const raw = await readFile(this.path, 'utf8')
      const parsed = JSON.parse(raw) as Record<string, unknown>
      this.fileKey = typeof parsed.tavilyApiKey === 'string' ? parsed.tavilyApiKey.trim() : ''
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') onWarning?.('搜索配置文件无效，已忽略')
    }
  }

  getTavilyKey(): string {
    return this.fileKey || this.envKey
  }

  view(): SearchSettingsView {
    const key = this.getTavilyKey()
    return {
      source: this.fileKey ? 'file' : this.envKey ? 'env' : 'none',
      tavilyKeyHint: key ? (key.length > 4 ? `••••${key.slice(-4)}` : '••••') : null
    }
  }

  /** tavilyApiKey 缺省表示不改；传空串表示清除网页保存的 Key（回落到环境变量或 Bing）。 */
  async update(body: Record<string, unknown>): Promise<SearchSettingsView> {
    if (body.tavilyApiKey === undefined) return this.view()
    if (typeof body.tavilyApiKey !== 'string') throw new SettingsError('Tavily Key 必须是字符串')
    const key = body.tavilyApiKey.trim()
    if (key.length > 500 || /\s/.test(key)) throw new SettingsError('Tavily Key 格式无效')
    await this.writeFile(key)
    this.fileKey = key
    return this.view()
  }

  private async writeFile(key: string): Promise<void> {
    await mkdir(dirname(this.path), { recursive: true })
    const temp = `${this.path}.tmp`
    await writeFile(temp, JSON.stringify({ tavilyApiKey: key }, null, 2), { encoding: 'utf8', mode: 0o600 })
    await rename(temp, this.path)
    await chmod(this.path, 0o600).catch(() => undefined)
  }
}
