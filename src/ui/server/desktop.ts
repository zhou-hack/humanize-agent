import { existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import type { RelayRuntime } from './relay_runtime.js'

type Relay = Pick<RelayRuntime, 'start' | 'stop' | 'unpair' | 'view' | 'activity'>

// 显式关闭和进程退出是两件事。只保存用户的开关，不复制地址、凭证或会话。
export class DesktopRelay {
  private changing = false
  private nextAttempt = 0

  constructor(
    private readonly relay: Relay,
    private readonly file = resolve('src/data/tray-relay.enabled')
  ) {}

  private async change(work: () => Promise<void>): Promise<void> {
    if (this.changing) throw new Error('手机连接正在切换')
    this.changing = true
    try {
      await work()
    } finally {
      this.changing = false
    }
  }

  get busy(): boolean { return this.changing || this.relay.activity.busy }

  async start(): Promise<void> {
    await this.change(async () => {
      await this.relay.start()
      mkdirSync(dirname(this.file), { recursive: true })
      writeFileSync(this.file, '1\n', { mode: 0o600 })
    })
  }

  async disable(unpair = false): Promise<void> {
    await this.change(async () => {
      rmSync(this.file, { force: true })
      if (unpair) await this.relay.unpair()
      else await this.relay.stop()
    })
  }

  async resume(now = Date.now()): Promise<void> {
    if (this.changing || this.relay.activity.running || now < this.nextAttempt || !existsSync(this.file)) return
    this.nextAttempt = now + 60000
    await this.change(async () => {
      const view = await this.relay.view()
      if (view.paired && !view.running) await this.relay.start()
      else if (!view.paired) rmSync(this.file, { force: true })
    })
  }
}

interface DesktopOptions {
  relay: DesktopRelay
  status: () => string
  busy: () => boolean
  close: () => Promise<void>
}

// 只用父进程管道管理服务，不提供网页关机接口。
export function runDesktop(options: DesktopOptions): void {
  const input = createInterface({ input: process.stdin })
  let stopping = false
  const emit = (line: string) => process.stdout.write('@enco ' + line + '\n')
  function tick() {
    if (stopping) return
    emit('state ' + (options.busy() ? 'busy ' : 'idle ') + options.status())
    void options.relay.resume().catch(() => emit('retry'))
  }
  const timer = setInterval(tick, 3000)
  const stop = (orphan: boolean) => {
    if (stopping) return
    if (!orphan && options.busy()) {
      emit('busy')
      return
    }
    stopping = true
    clearInterval(timer)
    input.close()
    process.stdin.pause()
    if (!orphan) emit('stopping')
    void options.close().then(() => process.exit(0), () => process.exit(1))
  }
  input.on('line', line => { if (line === 'stop') stop(false) })
  input.once('close', () => stop(true))
  process.stdout.on('error', () => stop(true))
  tick()
}
