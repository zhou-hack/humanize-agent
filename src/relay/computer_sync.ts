import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import path from 'node:path'

/**
 * 电脑界面续聊的同步记录，由两个进程共用：
 * - Web UI 后端在一轮对话结束后记下要同步的消息，它没有 Relay 的签名密钥；
 * - 桥接进程领到任务时记下「本机对话 → Relay 会话」的对应关系，并把待同步的消息发给 Relay。
 */
export interface ComputerSyncStore {
  /** 本机对话 ID → Relay 会话 ID。 */
  sessions: Record<string, string>
  /** 等待桥接发给 Relay 的消息，按先后顺序。 */
  pending: ComputerSyncMessage[]
}

export interface ComputerSyncMessage {
  contextId: string
  role: 'user' | 'assistant'
  content: string
}

export const DEFAULT_COMPUTER_SYNC_PATH = path.resolve(process.cwd(), 'src/data/computer-sync.json')
/** 待同步消息的上限；超过后丢弃最早的，避免 Relay 长时间不可用时文件无限增长。 */
const MAX_PENDING = 200

export class ComputerSync {
  constructor(private readonly file: string = DEFAULT_COMPUTER_SYNC_PATH) {}

  async load(): Promise<ComputerSyncStore> {
    try {
      const data = JSON.parse(await readFile(this.file, 'utf8')) as Partial<ComputerSyncStore>
      return { sessions: data.sessions ?? {}, pending: data.pending ?? [] }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { sessions: {}, pending: [] }
      throw error
    }
  }

  /** 记下本机对话对应的 Relay 会话。 */
  async bindConversation(contextId: string, sessionId: string): Promise<void> {
    await this.update((store) => ({ ...store, sessions: { ...store.sessions, [contextId]: sessionId } }))
  }

  /** 找到本机对话对应的 Relay 会话；这个对话不是由手机发起时返回 undefined。 */
  async sessionIdOf(contextId: string): Promise<string | undefined> {
    return (await this.load()).sessions[contextId]
  }

  /** 记下一条要同步给 Relay 的消息。 */
  async enqueue(message: ComputerSyncMessage): Promise<void> {
    await this.update((store) => ({ ...store, pending: [...store.pending, message].slice(-MAX_PENDING) }))
  }

  /** 桥接同步成功后调用，移除已经发出的消息。 */
  async remove(count: number): Promise<void> {
    await this.update((store) => ({ ...store, pending: store.pending.slice(count) }))
  }

  private async update(edit: (store: ComputerSyncStore) => ComputerSyncStore): Promise<void> {
    // 每次都重新读取：另一个进程可能刚写入过，不能用内存里的旧内容覆盖它。
    const store = await this.load()
    await mkdir(path.dirname(this.file), { recursive: true })
    const temp = `${this.file}.${process.pid}.tmp`
    await writeFile(temp, JSON.stringify(edit(store), null, 2))
    await rename(temp, this.file)
  }
}
