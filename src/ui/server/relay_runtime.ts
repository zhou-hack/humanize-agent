import { Bridge, type BridgeEvent, type BridgeOptions, type BridgeStatus } from '../../bridge/bridge.js'
import { IdentityStore } from '../../bridge/identity.js'
import { validateArchive } from '../../relay/phone_archive.js'
import { validateCampus, type CampusSnapshot } from '../../relay/campus.js'
import { ComputerSync } from '../../relay/computer_sync.js'
import { RelayClient } from '../../relay/client.js'
import { parseRelayUrl, type RelaySettings } from './relay_settings.js'

/** 界面上显示的桥接状态。 */
export interface RelayRuntimeView {
  /** 桥接是否正在运行（包括等待配对）。 */
  running: boolean
  /** 状态：等待配对、已连接、连接中断、已停止。 */
  phase: 'off' | BridgeStatus['phase']
  /** 状态说明。 */
  detail: string
  /** 本机是否已经保存了配对结果（重启后可直接连接）。 */
  paired: boolean
  /** 等待扫码时显示：配对码、二维码图片、过期时间。 */
  pairing: { code: string; qrPngBase64: string; expiresAt: number } | null
  /** 最近的任务：正在执行的任务，以及最近结束的一个。 */
  currentTask: { id: string; title: string } | null
  lastTask: { id: string; title: string; status: string } | null
  /** 最近的几条运行日志，新的在后。 */
  computerFiles: boolean
  sync: string
  log: string[]
}

export interface RelayRuntimeOptions {
  settings: RelaySettings
  /** 启动桥接所需的选项，与 Bridge 的同名选项含义相同。 */
  agentBaseUrl?: string
  workspaceDirectory: () => Promise<string>
  /** 测试用：替换身份存储与 Relay 客户端的创建方式。 */
  identityStore?: IdentityStore
  createRelay?: (options: { hostname: string; port: number }) => RelayClient
  /** 测试用：替换任务执行。 */
  executeTask?: BridgeOptions['executeTask']
  /** 测试用：传给桥接的等待时间。 */
  timing?: BridgeOptions['timing']
  /** 桥接的每一条通知（配对码、状态变化、任务进度、日志），先于内部状态更新发出。 */
  onEvent?: (event: BridgeEvent) => void
}

const LOG_LIMIT = 40

/** 调用方式不对时抛出的错误，接口层转成 409。 */
export class RelayRuntimeError extends Error {}

async function hasDeviceId(identity: IdentityStore): Promise<boolean> {
  const device = await identity.load()
  return device?.deviceId !== null && device?.deviceId !== undefined
}

/**
 * 在 Web UI 进程里运行桥接：开启、关闭、解除绑定，并把状态提供给界面。
 * 同一时间最多运行一个桥接。
 */
export class RelayRuntime {
  private readonly sync = new ComputerSync()
  private relay?: RelayClient
  private bridge: Bridge | undefined
  private controller: AbortController | undefined
  private done: Promise<void> = Promise.resolve()
  private phase: RelayRuntimeView['phase'] = 'off'
  private detail = '未开启'
  private pairing: RelayRuntimeView['pairing'] = null
  private currentTask: RelayRuntimeView['currentTask'] = null
  private lastTask: RelayRuntimeView['lastTask'] = null
  private readonly log: string[] = []
  private readonly identityStore: Promise<IdentityStore>
  private readonly createRelay: (options: { hostname: string; port: number }) => RelayClient
  private readonly agentBaseUrl: string | undefined
  private readonly workspaceDirectory: () => Promise<string>
  /** 最近一个任务的标题，任务结束时用来记录结果。 */
  private lastTaskTitle = ''

  constructor(private readonly options: RelayRuntimeOptions) {
    this.identityStore = options.identityStore ? Promise.resolve(options.identityStore) : IdentityStore.open()
    this.createRelay = options.createRelay ?? (({ hostname, port }) => new RelayClient({ hostname, port }))
    this.agentBaseUrl = options.agentBaseUrl
    this.workspaceDirectory = options.workspaceDirectory
  }

  get activity() {
    return { running: !!this.bridge, busy: !!this.currentTask, phase: this.phase }
  }

  async archive() {
    const snapshot = await (await this.identityStore).archive()
    if (!snapshot?.archive) return { archive: null }
    validateArchive(snapshot, 0)
    return { archive: snapshot.archive, updated_at: snapshot.updated_at, revision: snapshot.revision }
  }

  async campus(): Promise<CampusSnapshot | { board: null }> {
    const snapshot = await (await this.identityStore).campus()
    if (!snapshot?.board) return { board: null }
    validateCampus(snapshot, 0)
    return { board: snapshot.board, updated_at: snapshot.updated_at, revision: snapshot.revision }
  }

  /** 当前状态。 */
  async view(): Promise<RelayRuntimeView> {
    const paired = hasDeviceId(await this.identityStore)
    let sync: string
    try {
      sync = [this.bridge && this.phase === 'online' && !this.relay?.computerMessagesV2 ? '旧版服务仅同步正文' : '',
        this.phase === 'online' && this.relay?.computerMessagesV2 && !this.relay.computerFiles ? '服务不支持文件交付' : '',
        this.sync.status(), this.bridge?.campusStatus, this.bridge?.archiveStatus].filter(Boolean).join('，')
    } catch {
      sync = '同步队列不可用'
    }
    return {
      computerFiles: this.phase === 'online' && this.relay?.computerFiles === true,
      sync,
      running: this.bridge !== undefined,
      phase: this.phase,
      detail: this.detail,
      paired: await paired,
      pairing: this.pairing,
      currentTask: this.currentTask,
      lastTask: this.lastTask,
      log: [...this.log]
    }
  }

  /** 开启桥接：已配对时直接连接，否则显示配对码等待扫码。 */
  async start(): Promise<void> {
    if (this.bridge) await this.stop()
    const { hostname, port } = parseRelayUrl(this.options.settings.url)
    const controller = new AbortController()
    this.controller = controller
    this.pairing = null
    this.currentTask = null
    this.relay = this.createRelay({ hostname, port })
    const bridge = await Bridge.create({
      relay: this.relay,
      computerSync: this.sync,
      identityStore: await this.identityStore,
      agentBaseUrl: this.agentBaseUrl,
      workspaceDirectory: this.workspaceDirectory,
      output: () => undefined,
      signal: controller.signal,
      executeTask: this.options.executeTask,
      timing: this.options.timing,
      onEvent: (event) => { this.options.onEvent?.(event); this.handleEvent(event) }
    })
    this.bridge = bridge
    this.phase = 'pairing'
    this.detail = '正在连接'
    this.appendLog(`桥接已启动：Relay ${bridge.relayEndpoint}`)
    this.done = bridge.run().then(
      () => { this.finish('stopped', bridge.getStatus().detail || '已停止') },
      (error: unknown) => { this.finish('stopped', `桥接运行失败：${error instanceof Error ? error.message : String(error)}`) }
    )
  }

  /** 关闭桥接；正在执行的任务会被中止。 */
  async stop(): Promise<void> {
    const bridge = this.bridge
    if (!bridge) return
    this.controller?.abort()
    await this.done
    this.phase = 'off'
    this.detail = '已关闭'
    this.pairing = null
    this.currentTask = null
  }

  /** 解除绑定：关闭桥接并忘记设备，下次开启时重新扫码。 */
  async unpair(): Promise<void> {
    await this.stop()
    const identity = await this.identityStore
    if (!await hasDeviceId(identity)) throw new RelayRuntimeError('还没有绑定手机')
    const device = await identity.load()
    await identity.clearDeviceId()
    const { hostname, port } = parseRelayUrl(this.options.settings.url)
    this.sync.revoke(`https://${hostname}:${port}/${device?.deviceId}`)
    this.appendLog('已解除绑定')
  }

  /** 服务关闭时停止桥接。 */
  async close(): Promise<void> {
    await this.stop()
  }

  private finish(_phase: 'stopped', detail: string): void {
    this.bridge = undefined
    this.phase = 'stopped'
    this.detail = detail
    this.pairing = null
    this.currentTask = null
  }

  private handleEvent(event: BridgeEvent): void {
    switch (event.type) {
      case 'pairing':
        this.phase = 'pairing'
        this.detail = '等待手机扫码'
        this.pairing = { code: event.pairingCode, qrPngBase64: event.qrPngBase64, expiresAt: event.expiresAt }
        this.appendLog(`配对码：${event.pairingCode}（5 分钟内有效）`)
        break
      case 'online':
        this.phase = 'online'
        this.detail = '已连接'
        this.pairing = null
        break
      case 'status':
        // 等待扫码由 pairing 事件表示；离开等待状态后不再显示二维码
        this.phase = event.phase
        this.detail = event.detail
        this.pairing = null
        break
      case 'task_started':
        this.currentTask = { id: event.taskId, title: event.title }
        this.lastTaskTitle = event.title
        this.appendLog(`开始执行任务：${event.title}`)
        break
      case 'task_finished':
        this.currentTask = null
        this.lastTask = { id: event.taskId, title: this.lastTaskTitle, status: event.status }
        this.appendLog(`任务结束：${event.status}`)
        break
      case 'log':
        this.appendLog(event.message)
        break
    }
  }

  private appendLog(message: string): void {
    this.log.push(message)
    if (this.log.length > LOG_LIMIT) this.log.splice(0, this.log.length - LOG_LIMIT)
  }
}
