import { chmod, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { SettingsError } from './llm_settings.js'
import { DEFAULT_RELAY_HOST, DEFAULT_RELAY_PORT } from '../../relay/client.js'

export const DEFAULT_RELAY_SETTINGS_PATH = resolve(process.cwd(), 'src/data/relay-settings.json')
/** 环境变量里的地址优先于网页保存的地址，方便部署时统一指定。 */
const ENV_VARIABLE = 'HUMANIZE_RELAY_URL'

export interface RelaySettingsView {
  /** Relay 地址；为空表示使用默认地址。 */
  url: string
  /** 默认地址，界面用来做输入框的提示。 */
  defaultUrl: string
  /** 当前地址的来源：网页保存、环境变量，或默认值。 */
  source: 'file' | 'env' | 'default'
}

/**
 * Relay 地址。环境变量 HUMANIZE_RELAY_URL 优先于网页保存的值，
 * 每次启动桥接时读取，保存后无需重启。
 */
export class RelaySettings {
  private fileUrl = ''
  private envUrl = ''

  constructor(private readonly path: string = DEFAULT_RELAY_SETTINGS_PATH) {}

  async initialize(env: NodeJS.ProcessEnv, onWarning?: (message: string) => void): Promise<void> {
    this.envUrl = env[ENV_VARIABLE]?.trim() ?? ''
    if (this.envUrl) {
      try {
        parseRelayUrl(this.envUrl)
      } catch (error) {
        this.envUrl = ''
        onWarning?.(`${ENV_VARIABLE} 无效，已忽略：${error instanceof Error ? error.message : String(error)}`)
      }
    }
    try {
      const raw = await readFile(this.path, 'utf8')
      const parsed = JSON.parse(raw) as Record<string, unknown>
      this.fileUrl = typeof parsed.url === 'string' ? parsed.url.trim() : ''
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') onWarning?.('Relay 配置文件无效，已忽略')
    }
  }

  /** 当前生效的地址。 */
  get url(): string {
    return this.envUrl || this.fileUrl || defaultRelayUrl()
  }

  get fromEnvironment(): boolean {
    return this.envUrl !== ''
  }

  view(): RelaySettingsView {
    return {
      url: this.fileUrl || defaultRelayUrl(),
      defaultUrl: defaultRelayUrl(),
      source: this.envUrl ? 'env' : this.fileUrl ? 'file' : 'default'
    }
  }

  /** 保存地址；传空串表示恢复默认地址。 */
  async update(body: Record<string, unknown>): Promise<RelaySettingsView> {
    if (body.url !== undefined && typeof body.url !== 'string') throw new SettingsError('Relay 地址必须是字符串')
    const url = (body.url as string | undefined)?.trim() ?? ''
    if (url) parseRelayUrl(url)
    if (url === this.fileUrl) return this.view()
    await mkdir(dirname(this.path), { recursive: true })
    const temp = `${this.path}.tmp`
    await writeFile(temp, JSON.stringify({ url }, null, 2), { encoding: 'utf8', mode: 0o600 })
    await rename(temp, this.path)
    await chmod(this.path, 0o600).catch(() => undefined)
    this.fileUrl = url
    return this.view()
  }
}

export function defaultRelayUrl(): string {
  return `https://${DEFAULT_RELAY_HOST}:${DEFAULT_RELAY_PORT}`
}

/** 校验地址并拆出主机和端口；只支持 https。 */
export function parseRelayUrl(address: string): { hostname: string; port: number } {
  let parsed: URL
  try {
    parsed = new URL(address)
  } catch {
    throw new SettingsError(`Relay 地址不是有效的网址：${address}`)
  }
  if (parsed.protocol !== 'https:') throw new SettingsError('Relay 地址只支持 https，例如 https://relay.example.com:9174')
  if (!parsed.hostname || parsed.username || parsed.password || (parsed.pathname !== '/' && parsed.pathname !== '') || parsed.search || parsed.hash) {
    throw new SettingsError('Relay 地址只需填写主机和端口，例如 https://relay.example.com:9174')
  }
  return { hostname: parsed.hostname, port: parsed.port ? Number(parsed.port) : 443 }
}
