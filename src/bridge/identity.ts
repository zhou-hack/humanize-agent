import type { ArchiveSnapshot } from '../relay/phone_archive.js'
import type { CampusSnapshot } from '../relay/campus.js'
import { execFile } from 'node:child_process'
import { createPrivateKey, generateKeyPairSync, randomUUID, type KeyObject } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'

/** 设备身份所在的目录：当前 Windows 用户的本机应用数据目录，不随项目目录走。 */
export const DEFAULT_IDENTITY_DIRECTORY = join(homedir(), 'AppData', 'Local', 'AgentRelay')
const DEVICE_FILE = 'device.json'
const ARCHIVE_FILE = 'phone-archive.json'
const CAMPUS_FILE = 'campus.json'
const KEY_FILE = 'identity.key'
/** 记录正在运行桥接的进程号，用来保证同一时间只有一个桥接。 */
const LOCK_FILE = 'running.lock'
/** 本进程已经取得运行锁的目录。 */
const locksHeld = new Set<string>()
const FORMAT = 1

interface DeviceFile {
  format: typeof FORMAT
  name: string
  /** 32 字节原始公钥的十六进制。 */
  public_key: string
  /** 完成配对后才有。 */
  device_id?: string
}

export interface DeviceIdentity {
  name: string
  publicKeyHex: string
  privateKey: KeyObject
  /** 配对后 Relay 分配的设备 ID；未配对时为 null。 */
  deviceId: string | null
}

/**
 * 设备身份：Ed25519 密钥对与 Relay 分配的设备 ID。
 * 私钥用 Windows DPAPI（CurrentUser）加密后保存，只有这台电脑上的当前用户能解开。
 */
export class IdentityStore {
  private constructor(private readonly directory: string) {}

  static async open(directory: string = DEFAULT_IDENTITY_DIRECTORY): Promise<IdentityStore> {
    await mkdir(directory, { recursive: true })
    return new IdentityStore(directory)
  }

  /** 读出已保存的身份；没有身份或密钥解不开时生成新的密钥对。 */
  async loadOrCreate(): Promise<DeviceIdentity> {
    const existing = await this.load()
    if (existing) return existing
    const pair = generateKeyPairSync('ed25519')
    // SPKI DER 的最后 32 字节就是原始公钥
    const publicKeyHex = pair.publicKey.export({ type: 'spki', format: 'der' }).subarray(-32).toString('hex')
    const name = defaultDeviceName()
    await Promise.all([
      writeAtomic(join(this.directory, KEY_FILE), await dpapi.protect(pair.privateKey.export({ type: 'pkcs8', format: 'der' }))),
      writeAtomic(join(this.directory, DEVICE_FILE), JSON.stringify({ format: FORMAT, name, public_key: publicKeyHex }))
    ])
    return { name, publicKeyHex, privateKey: pair.privateKey, deviceId: null }
  }

  /** 读取已保存的身份；文件缺失、损坏或密钥解不开（换了 Windows 用户）时返回 null。 */
  async load(): Promise<DeviceIdentity | null> {
    let device: DeviceFile
    let privateKey: KeyObject
    try {
      device = JSON.parse(await readFile(join(this.directory, DEVICE_FILE), 'utf8')) as DeviceFile
      privateKey = createPrivateKey({
        key: await dpapi.unprotect(await readFile(join(this.directory, KEY_FILE))),
        format: 'der',
        type: 'pkcs8'
      })
    } catch {
      return null
    }
    if (device.format !== FORMAT || typeof device.public_key !== 'string' || typeof device.name !== 'string') {
      return null
    }
    return {
      name: device.name,
      publicKeyHex: device.public_key,
      privateKey,
      deviceId: typeof device.device_id === 'string' ? device.device_id : null
    }
  }

  /** 配对成功后保存 Relay 分配的设备 ID。 */
  async saveDeviceId(deviceId: string): Promise<void> {
    const device = JSON.parse(await readFile(join(this.directory, DEVICE_FILE), 'utf8')) as DeviceFile
    await writeAtomic(join(this.directory, DEVICE_FILE), JSON.stringify({ ...device, device_id: deviceId }))
  }

  campus() {
    return this.readSnapshot<CampusSnapshot>(CAMPUS_FILE)
  }

  archive() {
    return this.readSnapshot<ArchiveSnapshot>(ARCHIVE_FILE)
  }

  async saveArchive(deviceId: string, snapshot: ArchiveSnapshot): Promise<void> {
    await writeAtomic(join(this.directory, ARCHIVE_FILE), JSON.stringify({ deviceId, snapshot }))
  }

  /** 只读取本次配对的数据，不需要解开签名密钥。 */
  private async readSnapshot<T>(file: string): Promise<T | undefined> {
    try {
      const device = JSON.parse(await readFile(join(this.directory, DEVICE_FILE), 'utf8')) as DeviceFile
      if (!device.device_id) return
      const cached = JSON.parse(await readFile(join(this.directory, file), 'utf8')) as { deviceId: string; snapshot: T }
      if (cached.deviceId === device.device_id) return cached.snapshot
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    }
  }

  async saveCampus(deviceId: string, snapshot: CampusSnapshot): Promise<void> {
    await writeAtomic(join(this.directory, CAMPUS_FILE), JSON.stringify({ deviceId, snapshot }))
  }

  /** 忘记配对：删除设备 ID，密钥保留。 */
  async clearDeviceId(): Promise<void> {
    const device = JSON.parse(await readFile(join(this.directory, DEVICE_FILE), 'utf8')) as DeviceFile
    await rm(join(this.directory, CAMPUS_FILE), { force: true })
    await rm(join(this.directory, ARCHIVE_FILE), { force: true })
    const { device_id: _dropped, ...rest } = device
    await writeAtomic(join(this.directory, DEVICE_FILE), JSON.stringify(rest))
  }

  /**
   * 取得运行桥接的独占权：同一台电脑同一时间只能有一个桥接在运行（网页里开启的，或命令行启动的），
   * 否则会用同一个设备身份互相干扰。持有者退出时释放；进程异常退出留下的锁，按进程号判断后接管。
   * 已经取得时抛出错误。返回释放函数。
   */
  async acquireRunLock(): Promise<() => Promise<void>> {
    const file = join(this.directory, LOCK_FILE)
    const token = randomUUID()
    // 同一个进程里的第二次取得（比如界面里已经开启，又去点一次）：直接拒绝
    if (locksHeld.has(file)) throw new Error('另一个桥接正在运行')
    // 独占创建成功说明拿到了锁；文件已存在时，看持有者的进程是否还在
    const created = await writeFile(file, JSON.stringify({ pid: process.pid, token }), { flag: 'wx' })
      .then(() => true, (error: NodeJS.ErrnoException) => {
        if (error.code !== 'EEXIST') throw error
        return false
      })
    if (!created) {
      const holder = await readFile(file, 'utf8')
        .then((raw) => (JSON.parse(raw) as { pid?: number }).pid, () => undefined)
      // 读不出进程号，或者持有者还在运行：都不能接管
      if (holder === undefined || isProcessAlive(holder)) throw new Error('另一个桥接正在运行')
      await writeFile(file, JSON.stringify({ pid: process.pid, token }))
    }
    locksHeld.add(file)
    return async () => {
      locksHeld.delete(file)
      // 只删除自己这一次取得的锁；如果它已经被别的进程接管，就不要动
      const current = await readFile(file, 'utf8')
        .then((raw) => (JSON.parse(raw) as { token?: string }).token, () => undefined)
        .catch(() => undefined)
      if (current === token) await rm(file, { force: true })
    }
  }

  /** 重新生成密钥对。Relay 不允许同一把公钥再次配对，换密钥会注册成新设备。 */
  async rotateKey(): Promise<DeviceIdentity> {
    await rm(join(this.directory, CAMPUS_FILE), { force: true })
    await rm(join(this.directory, ARCHIVE_FILE), { force: true })
    await rm(join(this.directory, DEVICE_FILE), { force: true })
    await rm(join(this.directory, KEY_FILE), { force: true })
    return this.loadOrCreate()
  }
}

/** 进程是否还在运行：用来判断运行锁是不是上次异常退出留下的。 */
export function isProcessAlive(pid: number): boolean {
  try {
    // 信号 0 不做任何事，只检查进程是否存在
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

/** 设备名：Windows 的计算机名。 */
export function defaultDeviceName(): string {
  return (process.env.COMPUTERNAME || 'Computer').slice(0, 120)
}

/** 先写临时文件再改名：中断时不会留下写了一半的身份文件。 */
async function writeAtomic(path: string, data: string | Buffer): Promise<void> {
  const temp = `${path}.${process.pid}.tmp`
  await writeFile(temp, data)
  await rename(temp, path)
}

export type Protector = { protect: (bytes: Buffer) => Promise<Buffer>; unprotect: (bytes: Buffer) => Promise<Buffer> }

/** 用 PowerShell 调用 Windows DPAPI；密文与当前 Windows 用户绑定。 */
export const dpapi: Protector = {
  protect: (bytes) => runPowerShell(
    `[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Convert]::FromBase64String('${bytes.toString('base64')}'), $null, 'CurrentUser'))`
  ),
  unprotect: (bytes) => runPowerShell(
    `[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String('${bytes.toString('base64')}'), $null, 'CurrentUser'))`
  )
}

async function runPowerShell(script: string): Promise<Buffer> {
  // ProtectedData 在 System.Security 程序集里，PowerShell 默认不加载它
  const prefix = "$ErrorActionPreference = 'Stop'\n$ProgressPreference = 'SilentlyContinue'\nAdd-Type -AssemblyName System.Security\n[Console]::OutputEncoding = [System.Text.Encoding]::UTF8\n"
  const encoded = Buffer.from(prefix + script, 'utf16le').toString('base64')
  return new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      { encoding: 'utf8', timeout: 30_000, windowsHide: true },
      (error, stdout) => {
        if (error) {
          reject(new Error(`DPAPI 调用失败：${error.message.split('\n')[0] ?? '未知错误'}`))
          return
        }
        // -NonInteractive 下 PowerShell 会把「正在准备模块」之类的进度信息以 CLIXML 形式写到 stdout，只取 Base64
        const base64 = /(?:^|>)([A-Za-z0-9+/]+={0,2})(?=<|$)/.exec(stdout.trim())?.[1]
        if (!base64) {
          reject(new Error('DPAPI 调用失败：没有返回数据'))
          return
        }
        resolve(Buffer.from(base64, 'base64'))
      }
    )
  })
}
