import { createHash, randomUUID, sign, type KeyObject } from 'node:crypto'
import { lookup, resolve4 } from 'node:dns/promises'
import * as https from 'node:https'
import type { ClientRequest, IncomingMessage } from 'node:http'
import { isIP } from 'node:net'

/** 默认 Relay 直接按 IP 连接和校验证书，自定义域名仍使用其主机名校验。 */
export const DEFAULT_RELAY_HOST = '127.0.0.1'
export const DEFAULT_RELAY_PORT = 9174
export const MAX_FILE_BYTES = 16 * 1024 * 1024

const POLL_WAIT_SECONDS = 20
const DEFAULT_TIMEOUT_MS = 30_000
const POLL_TIMEOUT_MS = 35_000
const FILE_TIMEOUT_MS = 120_000
const MAX_RESPONSE_BYTES = MAX_FILE_BYTES + 1024 * 1024

/** Relay 返回了非 2xx 状态码；`detail` 是服务端给出的原因。 */
export class RelayError extends Error {
  constructor(
    readonly status: number,
    readonly detail: unknown
  ) {
    super(describe(status, detail))
    this.name = 'RelayError'
  }
}

function describe(status: number, detail: unknown): string {
  const reason = typeof detail === 'string' ? detail : detail === undefined ? '' : '请求参数无效'
  return `Relay 返回 HTTP ${status}${reason ? `：${reason}` : ''}`
}

/**
 * 上传用的文件名。Relay 按单字节编码读取文件名，非 ASCII 字符会存成乱码，
 * 所以这类名字换成 ASCII：保留扩展名，名字里加一段短哈希避免重名，例如 `report-1a2b3c4d.txt`。
 */
export function asciiFileName(name: string): string {
  if (/^[\x20-\x7e]+$/u.test(name)) return name
  const base = name.replaceAll('\\', '/').split('/').pop() || 'file'
  const match = /^(.*?)(\.[^.]+)?$/u.exec(base) ?? []
  const stem = (match[1] ?? '').replace(/[^\w.\- ()[\]]+/gu, '-').replace(/^[\s\-.]+|[\s\-.]+$/gu, '').replace(/\s+/gu, ' ') || 'file'
  const digest = createHash('sha256').update(base, 'utf8').digest('hex').slice(0, 8)
  return `${stem}-${digest}${match[2] ?? ''}`
}

export type AddressResolver = (hostname: string) => Promise<string>

export interface RelayDns {
  /** 直接向 DNS 服务器查 A 记录，不经过系统解析器（hosts 文件、代理软件的 TUN 模式等可能改写结果）。 */
  resolve4(hostname: string): Promise<string[]>
  /** 系统解析器。 */
  lookup(hostname: string): Promise<Array<{ address: string; family: number }>>
}

const defaultDns: RelayDns = {
  resolve4: (hostname) => resolve4(hostname),
  lookup: async (hostname) => (await lookup(hostname, { all: true })).filter((item) => item.family === 4)
}

/**
 * 域名 → IP：先查 DNS 的 A 记录，失败再用系统解析器，仍失败则沿用上一次解析到的地址。
 * 结果缓存一段时间，避免每个连接都查询。
 */
export function createAddressResolver(dns: RelayDns = defaultDns, options: { ttlMs?: number } = {}): AddressResolver {
  const ttlMs = options.ttlMs ?? 60_000
  const cache = new Map<string, { address: string; expiresAt: number }>()
  return async (hostname) => {
    if (isIP(hostname)) return hostname
    const cached = cache.get(hostname)
    if (cached && cached.expiresAt > Date.now()) return cached.address

    let address: string | undefined
    try {
      address = (await dns.resolve4(hostname))[0]
    } catch {
      // 查不到 A 记录时换系统解析器
    }
    if (!address) {
      try {
        address = (await dns.lookup(hostname))[0]?.address
      } catch {
        // 解析失败时沿用旧地址
      }
    }
    address ??= cached?.address
    if (!address) throw new Error(`无法解析 Relay 域名 ${hostname}`)

    cache.set(hostname, { address, expiresAt: Date.now() + ttlMs })
    return address
  }
}

export interface RelayHttpRequest {
  method: string
  /** 路径，带查询串。 */
  path: string
  headers: Record<string, string>
  body?: Buffer
  timeoutMs: number
}

export interface RelayHttpResponse {
  status: number
  headers: Record<string, string>
  body: Buffer
}

export type RelayTransport = (request: RelayHttpRequest) => Promise<RelayHttpResponse>

interface TransportDriver {
  protocol: string
  /** 发起请求；http 与 https 的 request 都可以。 */
  request: (options: Record<string, unknown>, callback: (response: IncomingMessage) => void) => ClientRequest
  /** 连接池；http 与 https 的 Agent 都可以。 */
  Agent: new (options: { keepAlive: boolean; keepAliveMsecs: number; maxSockets: number }) => unknown
}

const httpsDriver: TransportDriver = {
  protocol: 'https:',
  // 两者的选项与回调形状一致，差别只在默认协议与 TLS
  request: https.request as unknown as TransportDriver['request'],
  Agent: https.Agent as unknown as TransportDriver['Agent']
}

/** 按域名发请求、按解析出的 IP 建连接的 HTTPS 传输层。 */
export function createRelayTransport(options: {
  hostname: string
  port: number
  resolveAddress: AddressResolver
  /** 测试用：换成普通 HTTP。 */
  driver?: TransportDriver
}): RelayTransport {
  const driver = options.driver ?? httpsDriver
  const agent = new driver.Agent({ keepAlive: true, keepAliveMsecs: 15_000, maxSockets: 4 })
  // 只替换地址解析：Host 头、SNI 和证书校验仍按域名，连接走到解析出的 IP
  const lookupAddress: NonNullable<https.RequestOptions['lookup']> = (hostname, dnsOptions, callback) => {
    options.resolveAddress(hostname).then(
      (address) => {
        if (dnsOptions.all) callback(null, [{ address, family: isIP(address) }])
        else callback(null, address, isIP(address))
      },
      (error: Error) => callback(error, [])
    )
  }

  return (input) => new Promise((resolve, reject) => {
    const request = driver.request({
      protocol: driver.protocol,
      hostname: options.hostname,
      port: options.port,
      method: input.method,
      path: input.path,
      agent,
      lookup: lookupAddress,
      headers: { ...input.headers, 'Content-Length': String(input.body?.length ?? 0) },
      signal: AbortSignal.timeout(input.timeoutMs)
    }, (response) => {
      const chunks: Buffer[] = []
      let size = 0
      let oversized = false
      response.on('data', (chunk: Buffer) => {
        size += chunk.length
        if (size > MAX_RESPONSE_BYTES) {
          // 中止后响应流仍会触发 end：记下原因，在 end 里拒绝，否则会把截断的内容当成完整响应
          oversized = true
          request.destroy()
          return
        }
        chunks.push(chunk)
      })
      response.on('aborted', () => { oversized = true })
      response.on('error', reject)
      response.on('end', () => {
        if (oversized) {
          reject(new Error(`Relay 响应体超过 ${MAX_RESPONSE_BYTES >> 20} MiB`))
          return
        }
        const headers: Record<string, string> = {}
        for (const [name, value] of Object.entries(response.headers)) {
          if (value !== undefined) headers[name] = Array.isArray(value) ? (value[0] ?? '') : value
        }
        resolve({ status: response.statusCode ?? 0, headers, body: Buffer.concat(chunks) })
      })
    })
    request.on('error', (error) => {
      reject(error.name === 'AbortError' ? new Error(`请求 Relay 超时：${input.method} ${input.path}`) : error)
    })
    request.end(input.body)
  })
}

export interface DeviceCredentials {
  deviceId: string
  privateKey: KeyObject
  publicKeyHex: string
}

/** 签名原文：方法、路径（含查询串）、时间戳、请求 ID、请求体的 SHA-256，用换行连接，末尾没有换行。 */
export function canonicalRequest(input: {
  method: string
  path: string
  timestamp: string
  requestId: string
  body?: Uint8Array
}): string {
  const digest = createHash('sha256').update(input.body ?? new Uint8Array(0)).digest('hex')
  return [input.method.toUpperCase(), input.path, input.timestamp, input.requestId, digest].join('\n')
}

/** Ed25519 签名，128 个十六进制字符。 */
export function requestSignature(
  input: Parameters<typeof canonicalRequest>[0],
  privateKey: KeyObject
): string {
  return sign(null, Buffer.from(canonicalRequest(input), 'utf8'), privateKey).toString('hex')
}

export interface PairingInfo {
  pairing_id: string
  pairing_code: string
  poll_secret: string
  expires_at: string
  /** 配对二维码 PNG。 */
  qr_png_base64: string
}

export interface RelayFile {
  file_id: string
  name: string
  size: number
  content_type: string
  sha256: string
  expired: boolean
}

export interface RelayTask {
  task_id: string
  session_id: string
  /** Relay 会话绑定的本机对话 ID；首次任务为 null。 */
  context_id: string | null
  create_context: boolean
  title: string
  prompt: string
  context_format: string | null
  files: RelayFile[]
  lease_expires_at: string
}

export interface PhoneResponse {
  event_id: number
  request_event_id: number
  response: Record<string, unknown>
  created_at: string
}

export interface UploadedFile {
  file_id: string
  name: string
  size: number
  content_type: string
  sha256: string
  expired: boolean
}

interface ClientRequestOptions {
  method: 'GET' | 'POST'
  path: string
  body?: Buffer
  headers?: Record<string, string>
  timeoutMs?: number
  /** 配对接口不带设备签名。 */
  unsigned?: boolean
}

export interface RelayClientOptions {
  hostname?: string
  port?: number
  credentials?: DeviceCredentials
  /** 测试用：替换域名解析与传输层。 */
  resolveAddress?: AddressResolver
  transport?: RelayTransport
}

export class RelayClient {
  private credentials: DeviceCredentials | undefined
  private readonly hostname: string
  private readonly port: number
  private readonly resolveAddress: AddressResolver
  private readonly transport: RelayTransport

  constructor(options: RelayClientOptions = {}) {
    this.hostname = options.hostname ?? DEFAULT_RELAY_HOST
    this.port = options.port ?? DEFAULT_RELAY_PORT
    this.credentials = options.credentials
    this.resolveAddress = options.resolveAddress ?? createAddressResolver()
    this.transport = options.transport ?? createRelayTransport({
      hostname: this.hostname,
      port: this.port,
      resolveAddress: this.resolveAddress
    })
  }

  get endpoint(): string {
    return `https://${this.hostname}:${this.port}`
  }

  /** 实际连接的 IP。 */
  resolve(): Promise<string> {
    return this.resolveAddress(this.hostname)
  }

  setCredentials(credentials: DeviceCredentials): void {
    this.credentials = credentials
  }

  async health(): Promise<{ status: string }> {
    return this.json<({ status: string })>({ method: 'GET', path: '/health', unsigned: true })
  }

  /** 发起配对，返回配对码与二维码；二维码 5 分钟内有效。 */
  async pair(name: string, publicKeyHex: string): Promise<PairingInfo> {
    return this.json<PairingInfo>({
      method: 'POST',
      path: '/api/v1/devices/pair/start',
      body: Buffer.from(JSON.stringify({ name, public_key: publicKeyHex }), 'utf8'),
      headers: { 'Content-Type': 'application/json' },
      unsigned: true
    })
  }

  /** 查询配对进度；配对请求不存在（404）按已过期处理。 */
  async pairingStatus(pairingId: string, pollSecret: string): Promise<{ status: 'pending' | 'approved' | 'expired'; device_id?: string }> {
    try {
      return await this.json<{ status: 'pending' | 'approved' | 'expired'; device_id?: string }>({
        method: 'GET',
        path: `/api/v1/devices/pair/${encodeURIComponent(pairingId)}/status`,
        headers: { 'X-Pairing-Secret': pollSecret },
        unsigned: true
      })
    } catch (error) {
      if (error instanceof RelayError && error.status === 404) return { status: 'expired' }
      throw error
    }
  }

  /** 设备心跳：只刷新在线状态，不续任务租约。 */
  computerMessagesV2 = false
  archiveSupported = false
  campusSupported = false
  computerFiles = false

  async heartbeat(): Promise<void> {
    const response = await this.json<{ computer_messages_version?: number; campus_version?: number; archive_version?: number; computer_files_version?: number }>({ method: 'POST', path: '/api/v1/devices/heartbeat' })
    this.computerMessagesV2 = response.computer_messages_version === 2
    this.archiveSupported = response.archive_version === 1
    this.campusSupported = response.campus_version === 1
    this.computerFiles = response.computer_files_version === 1
  }

  async archive(after: number): Promise<import('./phone_archive.js').ArchiveSnapshot> {
    return this.json({ method: 'GET', path: '/api/v1/archive?after=' + after, timeoutMs: 10000 })
  }

  async campus(after: number): Promise<import('./campus.js').CampusSnapshot> {
    return this.json({ method: 'GET', path: '/api/v1/campus?after=' + after, timeoutMs: 5000 })
  }

  /** 领取一个任务；最多等 20 秒，没有任务时返回 null。 */
  async poll(): Promise<RelayTask | null> {
    const result = await this.json<{ task: RelayTask | null }>({
      method: 'GET',
      path: `/api/v1/tasks/poll?wait_seconds=${POLL_WAIT_SECONDS}`,
      timeoutMs: POLL_TIMEOUT_MS
    })
    return result.task
  }

  /** 上报任务事件，同时续租。 */
  async sendEvent(taskId: string, event_type: string, payload: Record<string, unknown>): Promise<{ event_id: number; status: string }> {
    return this.json({
      method: 'POST',
      path: `/api/v1/tasks/${encodeURIComponent(taskId)}/events`,
      body: Buffer.from(JSON.stringify({ event_type, payload }), 'utf8'),
      headers: { 'Content-Type': 'application/json' }
    })
  }

  /** 读取手机对审批与提问的回复，同时续租。 */
  async responses(taskId: string, afterId: number): Promise<PhoneResponse[]> {
    const result = await this.json<{ responses: PhoneResponse[] }>({
      method: 'GET',
      path: `/api/v1/device/tasks/${encodeURIComponent(taskId)}/responses?after_id=${afterId}`
    })
    return result.responses
  }

  /**
   * 上传成品文件（原始字节，最多 16 MiB）。
   * Relay 按单字节编码读取文件名，非 ASCII 字符会存成乱码，
   * 所以中文等文件名会被替换成 ASCII 名字（`原名的 ASCII 安全形式-<短哈>.扩展名`），原名不改变文件内容。
   */
  async uploadFile(taskId: string, name: string, contentType: string, bytes: Buffer): Promise<UploadedFile> {
    return this.json({
      method: 'POST',
      path: `/api/v1/tasks/${encodeURIComponent(taskId)}/files`,
      body: bytes,
      headers: { 'Content-Type': contentType, 'X-File-Name': asciiFileName(name) },
      timeoutMs: FILE_TIMEOUT_MS
    })
  }

  /** 下载附件，返回文件字节与响应头里的摘要。 */
  async downloadFile(fileId: string): Promise<{ bytes: Buffer; sha256: string | null }> {
    const response = await this.request({
      method: 'GET',
      path: `/api/v1/device/files/${encodeURIComponent(fileId)}`,
      timeoutMs: FILE_TIMEOUT_MS
    })
    return { bytes: response.body, sha256: response.headers['x-content-sha256'] ?? null }
  }

  /** 提交最终结果；成功时 `result` 保存为助手消息。 */
  async finishTask(taskId: string, result: { status: 'completed' | 'failed' | 'cancelled'; result?: string; file_ids?: string[] }): Promise<void> {
    await this.request({
      method: 'POST',
      path: `/api/v1/tasks/${encodeURIComponent(taskId)}/result`,
      body: Buffer.from(JSON.stringify({ status: result.status, result: result.result, file_ids: result.file_ids ?? [] }), 'utf8'),
      headers: { 'Content-Type': 'application/json' }
    })
  }

  /**
   * 把电脑界面上续聊的一条消息同步给 Relay，手机从消息列表里读取。
   * `contextId` 必须是这个会话绑定的本机对话 ID，否则 Relay 返回 409。
   */
  async syncComputerMessage(sessionId: string, contextId: string, role: 'user' | 'assistant', content: string,
    message: import('./computer_sync.js').ComputerMessage): Promise<number> {
    const extra = this.computerMessagesV2 ? {
      client_message_id: message.id, turn_id: message.turn,
      ...(role === 'assistant' ? { artifacts: JSON.parse(message.artifacts) } : {})
    } : {}
    const response = await this.json<{ message_id: number }>({
      method: 'POST',
      path: `/api/v1/sessions/${encodeURIComponent(sessionId)}/computer-messages`,
      body: Buffer.from(JSON.stringify({ context_id: contextId, role, content, ...extra }), 'utf8'),
      headers: { 'Content-Type': 'application/json' }
    })
    if (!Number.isSafeInteger(response.message_id) || response.message_id <= 0) throw new Error('消息回执无效')
    return response.message_id
  }

  async shareFile(message: import('./computer_sync.js').ComputerMessage, file: { name: string; bytes: Buffer; sha256: string }): Promise<number> {
    if (!this.computerFiles) throw new Error('当前 Relay 不支持会话文件')
    if (file.bytes.length > MAX_FILE_BYTES || createHash('sha256').update(file.bytes).digest('hex') !== file.sha256) {
      throw new RelayError(422, '本地文件快照校验失败')
    }
    const header = JSON.stringify({
      client_message_id: message.id, context_id: message.context, name: file.name, sha256: file.sha256
    })
    const result = await this.json<{ message_id: number; sha256: string }>({
      method: 'POST',
      path: '/api/v1/sessions/' + encodeURIComponent(message.session) + '/computer-files',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: Buffer.concat([Buffer.from(header + '\n'), file.bytes]),
      timeoutMs: FILE_TIMEOUT_MS
    })
    if (result.sha256 !== file.sha256 || !Number.isSafeInteger(result.message_id) || result.message_id <= 0) {
      throw new Error('文件回执校验失败')
    }
    return result.message_id
  }

  private async request(options: ClientRequestOptions): Promise<RelayHttpResponse> {
    const headers: Record<string, string> = { ...options.headers }
    if (!options.unsigned) {
      const credentials = this.credentials
      if (!credentials) throw new Error('设备尚未完成配对')
      const timestamp = String(Math.floor(Date.now() / 1000))
      const requestId = randomUUID()
      Object.assign(headers, {
        'X-Device-ID': credentials.deviceId,
        'X-Timestamp': timestamp,
        'X-Request-ID': requestId,
        'X-Signature': requestSignature({
          method: options.method,
          path: options.path,
          timestamp,
          requestId,
          body: options.body
        }, credentials.privateKey)
      })
    }
    const response = await this.transport({
      method: options.method,
      path: options.path,
      headers,
      body: options.body,
      timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS
    })
    if (response.status < 200 || response.status >= 300) {
      let detail: unknown
      try {
        detail = (JSON.parse(response.body.toString('utf8')) as { detail?: unknown }).detail
      } catch {
        detail = undefined
      }
      throw new RelayError(response.status, detail)
    }
    return response
  }

  private async json<T>(options: ClientRequestOptions): Promise<T> {
    const response = await this.request(options)
    return JSON.parse(response.body.toString('utf8')) as T
  }
}
