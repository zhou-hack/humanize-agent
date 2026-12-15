import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULT_AGENT_BASE_URL } from './agent.js'
import { IdentityStore, type DeviceIdentity } from './identity.js'
import { RelayClient, RelayError, type RelayTask } from '../relay/client.js'
import { validateArchive } from '../relay/phone_archive.js'
import { validateCampus } from '../relay/campus.js'
import { ComputerSync } from '../relay/computer_sync.js'
import { TaskAbandoned, TaskExecutor, type TaskOutcome } from './executor.js'

/** 通信失败后重试前的等待时间，逐次加长。 */
const POLL_BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 15_000]
const HEARTBEAT_MS = 10_000
/** 两次领取之间的最小间隔，防止 Relay 立即回应时连续请求。 */
const MIN_POLL_INTERVAL_MS = 1_000
/** 配对码的有效期。 */
const PAIRING_TTL_MS = 5 * 60_000
/** 查询配对进度的间隔。 */
const PAIRING_POLL_MS = 2_000

export interface BridgeOptions {
  relay?: RelayClient
  identityStore?: IdentityStore
  agentBaseUrl?: string
  /** 当前工作区；每次领取任务前读取。 */
  workspaceDirectory: () => Promise<string>
  /** 输出日志与给用户看的提示。 */
  output?: (message: string) => void
  /** 显示配对二维码（PNG 的 Base64）。 */
  showQr?: (pngBase64: string) => void | Promise<void>
  /** 控制桥接的启停。 */
  signal?: AbortSignal
  /** 测试用：是否自动领取任务。 */
  poll?: boolean
  /** 测试用：替换任务执行；缺省用 TaskExecutor 把任务交给本机后端。 */
  executeTask?: (task: RelayTask, signal: AbortSignal) => Promise<TaskOutcome>
  /** 电脑界面续聊的同步记录；缺省写入 src/data/computer-sync.json。 */
  computerSync?: ComputerSync
  /** 状态变化时通知界面：配对码、连接状态、任务进度。 */
  onEvent?: (event: BridgeEvent) => void
  /** 各环节的等待时间；缺省值适合命令行，界面里可以调小。 */
  timing?: Partial<BridgeTiming>
}

export interface BridgeTiming {
  /** 查询配对进度的间隔。 */
  pairingPollMs: number
  /** 空轮询之间的最小间隔。 */
  minPollIntervalMs: number
  /** 通信失败后重试前的等待时间，逐次加长。 */
  backoffMs: number[]
}

const DEFAULT_TIMING: BridgeTiming = {
  pairingPollMs: 2_000,
  minPollIntervalMs: MIN_POLL_INTERVAL_MS,
  backoffMs: POLL_BACKOFF_MS
}

/** 桥接推给界面的通知。 */
export type BridgeEvent =
  /** 发起了新的配对：显示二维码和配对码，5 分钟内有效。 */
  | { type: 'pairing'; pairingCode: string; qrPngBase64: string; expiresAt: number }
  /** 配对成功，开始领取任务。 */
  | { type: 'online' }
  /** 状态变化：`paused` 表示连接中断、正在重试，`stopped` 表示已停止（`detail` 说明原因）。 */
  | { type: 'status'; phase: 'online' | 'paused' | 'stopped'; detail: string }
  /** 领到了一个手机任务，开始执行。 */
  | { type: 'task_started'; taskId: string; title: string }
  /** 任务结束并已提交结果。 */
  | { type: 'task_finished'; taskId: string; status: TaskOutcome['status'] }
  /** 运行日志。 */
  | { type: 'log'; message: string }

export interface BridgeStatus {
  phase: 'pairing' | 'online' | 'paused' | 'stopped'
  detail: string
}

/**
 * 桥接进程：配对 → 心跳 → 领取任务 → 执行 → 回报结果。
 */
export class Bridge {
  private readonly relay: RelayClient
  private readonly identityStore: IdentityStore
  private readonly agentBaseUrl: string
  private readonly workspaceDirectory: () => Promise<string>
  private readonly output: (message: string) => void
  private readonly signal: AbortSignal
  private readonly poll: boolean
  private readonly showQr: ((pngBase64: string) => void | Promise<void>) | undefined
  private readonly executeTask: BridgeOptions['executeTask']
  private readonly onEvent: ((event: BridgeEvent) => void) | undefined
  private readonly timing: BridgeTiming
  private readonly computerSync: ComputerSync
  private identity: DeviceIdentity | undefined
  private status: BridgeStatus = { phase: 'stopped', detail: '' }

  private constructor(options: BridgeOptions, identityStore: IdentityStore) {
    this.relay = options.relay ?? new RelayClient()
    this.identityStore = identityStore
    this.agentBaseUrl = options.agentBaseUrl ?? DEFAULT_AGENT_BASE_URL
    this.workspaceDirectory = options.workspaceDirectory
    this.output = options.output ?? ((message) => process.stdout.write(`${message}\n`))
    this.signal = options.signal ?? new AbortController().signal
    this.poll = options.poll ?? true
    this.showQr = options.showQr
    this.executeTask = options.executeTask
    this.computerSync = options.computerSync ?? new ComputerSync()
    this.onEvent = options.onEvent
    this.timing = { ...DEFAULT_TIMING, ...options.timing }
  }

  static async create(options: BridgeOptions): Promise<Bridge> {
    return new Bridge(options, options.identityStore ?? await IdentityStore.open())
  }

  getStatus(): BridgeStatus {
    return this.status
  }

  /** Relay 的访问地址。 */
  get relayEndpoint(): string {
    return this.relay.endpoint
  }

  /** 更新状态并通知界面。 */
  private setStatus(phase: BridgeStatus['phase'], detail: string): void {
    this.status = { phase, detail }
    if (phase !== 'pairing') this.onEvent?.({ type: 'status', phase, detail })
  }

  /** 写一条日志：输出到终端，同时通知界面。 */
  private log(message: string): void {
    this.output(message)
    this.onEvent?.({ type: 'log', message })
  }

  /**
   * 启动桥接，直到 `signal` 中止。被中止时正常返回；
   * 配对时无法连接 Relay、本机身份无法建立，或另一个桥接正在运行时抛出错误。
   */
  async run(): Promise<void> {
    // 同一时间只允许一个桥接使用这份设备身份；无论怎么退出都释放
    const release = await this.identityStore.acquireRunLock()
    try {
      this.identity = await this.identityStore.loadOrCreate()
      this.relay.setCredentials({
        deviceId: this.identity.deviceId ?? '',
        privateKey: this.identity.privateKey,
        publicKeyHex: this.identity.publicKeyHex
      })
      await this.ensurePaired()
      // 中止，或设备被撤销（已在 ensurePaired 里说明）：不再进入主循环
      if (this.signal.aborted || this.status.phase === 'stopped') return
      const stop = new AbortController()
      const outgoing = this.sendQueued(AbortSignal.any([this.signal, stop.signal]))
      try {
        await this.loop()
      } finally {
        stop.abort()
        await outgoing
      }
    } catch (error) {
      if (this.signal.aborted) return
      throw error
    } finally {
      await release()
      // 无论怎么退出（中止、出错、设备被撤销），都不再显示「等待扫码」或「已连接」
      if (this.status.phase !== 'stopped') this.status = { phase: 'stopped', detail: '已停止' }
    }
  }

  /** 未配对时发起配对：显示二维码，等待手机确认。 */
  private async ensurePaired(): Promise<void> {
    const identity = this.identity as DeviceIdentity
    if (identity.deviceId) {
      // 已配对：用一次签名心跳确认设备仍然有效
      try {
        await this.relay.heartbeat()
        this.setStatus('online', '已连接 Relay')
        return
      } catch (error) {
        if (!(error instanceof RelayError) || error.status !== 401) throw error
        // 设备被撤销（手机上解除了绑定）：停止运行，由用户决定何时重新配对
        await this.identityStore.clearDeviceId()
        this.computerSync.revoke(this.syncTarget)
        this.setStatus('stopped', '设备已被撤销，请重新配对')
        this.log('Relay 拒绝了这台设备（可能已在手机上解除绑定），桥接已停止。确认后重新开启即可发起新的配对。')
        return
      }
    }

    this.setStatus('pairing', '等待手机扫码')
    let failures = 0
    while (!this.signal.aborted) {
      let pairing: Awaited<ReturnType<RelayClient['pair']>>
      try {
        pairing = await this.relay.pair(identity.name, identity.publicKeyHex)
      } catch (error) {
        if (this.signal.aborted) return
        failures += 1
        const delay = this.timing.backoffMs[Math.min(failures - 1, this.timing.backoffMs.length - 1)] as number
        this.log(`发起配对失败：${describe(error)}；${Math.round(delay / 1000)} 秒后重试`)
        await sleep(delay, this.signal).catch(() => undefined)
        continue
      }
      failures = 0
      await this.showPairing(pairing)
      const expiresAt = Date.now() + PAIRING_TTL_MS
      // 配对码 5 分钟内有效：期间轮询进度，手机确认后保存设备 ID
      while (!this.signal.aborted && Date.now() < expiresAt) {
        await sleep(this.timing.pairingPollMs, this.signal)
        let result: Awaited<ReturnType<RelayClient['pairingStatus']>>
        try {
          result = await this.relay.pairingStatus(pairing.pairing_id, pairing.poll_secret)
        } catch (error) {
          // 暂时查不到进度（网络抖动）：不影响配对，下一轮再查
          this.log(`查询配对进度失败：${describe(error)}`)
          continue
        }
        if (result.status === 'approved' && result.device_id) {
          identity.deviceId = result.device_id
          await this.identityStore.saveDeviceId(result.device_id)
          this.relay.setCredentials({
            deviceId: result.device_id,
            privateKey: identity.privateKey,
            publicKeyHex: identity.publicKeyHex
          })
          this.log('配对成功。')
          await this.relay.heartbeat()
          this.setStatus('online', '已连接 Relay')
          return
        }
        // 过期或查不到：换一个新的配对码继续等
        if (result.status === 'expired') break
      }
    }
  }

  /** 把配对码和二维码交给界面：发事件，并按需要调用显示回调。 */
  private async showPairing(pairing: Awaited<ReturnType<RelayClient['pair']>>): Promise<void> {
    this.onEvent?.({
      type: 'pairing',
      pairingCode: pairing.pairing_code,
      qrPngBase64: pairing.qr_png_base64,
      expiresAt: Date.now() + PAIRING_TTL_MS
    })
    if (this.showQr) {
      // 配对码和二维码图片是同一个授权码的两种形式，手机扫码或手动输入都可以
      this.output(`配对码：${pairing.pairing_code}（5 分钟内有效）`)
      await this.showQr(pairing.qr_png_base64)
      return
    }
    // 没有提供显示方式时，把二维码存到临时目录并提示路径
    const file = join(tmpdir(), 'humanize-relay-pairing.png')
    await writeFile(file, Buffer.from(pairing.qr_png_base64, 'base64'))
    this.output(`配对码：${pairing.pairing_code}（5 分钟内有效）\n二维码已保存：${file}\n请用 enco 扫码配对。`)
  }

  /** 主循环：领取并执行任务。轮询本身是签名请求，会刷新在线状态。网络错误按退避重试。 */
  private async loop(): Promise<void> {
    let failures = 0
    let previousPollAt = 0
    while (!this.signal.aborted) {
      try {
        await this.refreshPhoneData()
        if (!this.poll) {
          // 暂停领取：保持心跳，避免 30 秒没有签名请求而显示离线
          await this.relay.heartbeat()
          await sleep(HEARTBEAT_MS, this.signal)
          continue
        }
        previousPollAt = Date.now()
        const task = await this.relay.poll()
        failures = 0
        // 之前断开过：现在能正常领取，通信已恢复
        if (this.status.phase === 'paused') this.setStatus('online', '已连接 Relay')
        if (task) {
          await this.refreshPhoneData()
          await this.runTask(task)
          continue
        }
        // Relay 正常会在没有任务时等满 20 秒；万一它立即回应，保证两次轮询之间有间隔，避免连续请求
        await this.throttlePoll(previousPollAt)
      } catch (error) {
        if (this.signal.aborted) break
        failures += 1
        if (error instanceof RelayError && error.status === 401) {
          await this.identityStore.clearDeviceId()
          this.computerSync.revoke(this.syncTarget)
          this.setStatus('stopped', '设备已被撤销，请重新配对')
          this.log('Relay 拒绝了这台设备的请求（401），桥接已停止。请在手机上确认设备状态后重新开启。')
          return
        }
        if (error instanceof TaskAbandoned) {
          // 任务已被 Relay 结束，继续领取下一个
          continue
        }
        const backoff = this.timing.backoffMs
        const delay = backoff[Math.min(failures - 1, backoff.length - 1)] as number
        this.log(`与 Relay 通信失败：${describe(error)}；${Math.round(delay / 1000)} 秒后重试`)
        this.setStatus('paused', '连接中断，正在重试')
        await sleep(delay, this.signal).catch(() => undefined)
      }
    }
    this.setStatus('stopped', '已停止')
  }

  /** 两次领取之间的最小间隔；只有 Relay 立即回应「没有任务」时才会用到，正常的 20 秒长轮询不受影响。 */
  private async throttlePoll(startedAt: number): Promise<void> {
    const remaining = this.timing.minPollIntervalMs - (Date.now() - startedAt)
    if (remaining > 0) await sleep(remaining, this.signal).catch(() => undefined)
  }

  private archiveRevision: number | undefined
  archiveStatus = ''

  private async refreshPhoneData(): Promise<void> {
    await this.refreshCampus()
    if (!this.relay.archiveSupported || !this.identity?.deviceId || this.signal.aborted) return
    try {
      const after = this.archiveRevision ?? 0
      const snapshot = await this.relay.archive(after)
      validateArchive(snapshot, after)
      if (snapshot.archive !== undefined && this.archiveRevision !== snapshot.revision) {
        await this.identityStore.saveArchive(this.identity.deviceId, snapshot)
        this.archiveRevision = snapshot.revision
        this.archiveStatus = snapshot.archive
          ? '已同步 ' + snapshot.archive.chats.length + ' 条手机对话和手机记忆' : '未同步手机聊天与记忆'
      }
    } catch (error) {
      if (error instanceof RelayError && error.status === 401) throw error
      this.archiveStatus = '手机聊天与记忆更新失败，将重试'
      this.archiveRevision = undefined
    }
  }

  private campusRevision: number | undefined
  campusStatus = ''

  private async refreshCampus(): Promise<void> {
    if (!this.relay.campusSupported || !this.identity?.deviceId) return
    try {
      const after = this.campusRevision ?? 0
      const snapshot = await this.relay.campus(after)
      validateCampus(snapshot, after)
      if (snapshot.board !== undefined && this.campusRevision !== snapshot.revision) {
        await this.identityStore.saveCampus(this.identity.deviceId, snapshot)
        this.campusRevision = snapshot.revision
        this.campusStatus = snapshot.board ? '校园看板已同步 ' + snapshot.board.cards.length + ' 张卡片' : '尚未同步校园看板'
      }
    } catch (error) {
      if (error instanceof RelayError && error.status === 401) throw error
      this.campusStatus = '校园看板更新失败，将重试'
      this.campusRevision = undefined
    }
  }

  private get syncTarget(): string {
    return this.relay.endpoint + '/' + this.identity!.deviceId
  }

  // 长轮询和上传各自等待网络，领取任务后可立即开始续租。
  private async sendQueued(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      try {
        const messages = this.computerSync.ready(this.syncTarget)
        if (!messages.length) {
          await sleep(1000, signal).catch(() => undefined)
          continue
        }
        for (const m of messages) {
          if (signal.aborted) return
          try {
            const receipt = m.attachment
              ? await this.relay.shareFile(m, this.computerSync.upload(m.id, this.syncTarget))
              : await this.relay.syncComputerMessage(m.session, m.context, m.role, m.content, m)
            this.computerSync.acknowledge(m.id, receipt)
          } catch (error) {
            if (error instanceof RelayError && error.status === 401) return // 配对撤销由主循环统一处理
            this.computerSync.failed(m, error instanceof RelayError ? error.status : undefined)
          }
        }
      } catch {
        this.log('同步队列暂不可用，稍后重试')
        await sleep(5000, signal).catch(() => undefined)
      }
    }
  }

  private async runTask(task: RelayTask): Promise<void> {
    this.onEvent?.({ type: 'task_started', taskId: task.task_id, title: task.title })
    const log = (message: string): void => { this.log(message) }
    const execute = this.executeTask ?? (async (target: RelayTask, signal: AbortSignal) => new TaskExecutor({
      relay: this.relay,
      agentBaseUrl: this.agentBaseUrl,
      workspaceDirectory: await this.workspaceDirectory(),
      computerSync: this.computerSync,
      syncTarget: this.syncTarget,
      log
    }).execute(target, signal))
    let outcome: TaskOutcome
    try {
      await this.relay.sendEvent(task.task_id, 'started', {})
      outcome = await execute(task, this.signal)
    } catch (error) {
      // Relay 已不再接受这个任务（租约失效、设备被撤销）：停止回报，由用户决定是否重试
      if (error instanceof TaskAbandoned || this.signal.aborted) {
        this.log(`任务 ${task.task_id}：${this.signal.aborted ? '桥接已停止，' : ''}Relay 已不再接受这个任务，未提交结果。`)
        this.onEvent?.({ type: 'task_finished', taskId: task.task_id, status: 'cancelled' })
        return
      }
      outcome = { status: 'failed', text: '', fileIds: [], reason: describe(error) }
    }
    const summary = outcome.text || outcome.reason
    try {
      await this.relay.finishTask(task.task_id, {
        status: outcome.status,
        ...(summary ? { result: summary } : {}),
        file_ids: outcome.fileIds
      })
      this.log(`任务 ${task.task_id}：${outcome.status}${outcome.fileIds.length > 0 ? `，交付 ${outcome.fileIds.length} 个文件` : ''}`)
    } catch (error) {
      // 结果没提交成功时任务会因租约过期被标记为失败；这里如实记录，不做自动重试，
      // 因为重试会让已经写入对话的结果重复执行
      this.log(`任务 ${task.task_id}：提交结果失败：${describe(error)}`)
    }
    this.onEvent?.({ type: 'task_finished', taskId: task.task_id, status: outcome.status })
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve() }, ms)
    const onAbort = (): void => { clearTimeout(timer); reject(new Error('已取消')) }
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) onAbort()
  })
}
