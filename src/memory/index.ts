import { GrowthService } from '../growth/index.js'
import type { LlmClient } from '../llm/types.js'
import { CoreMemory } from './core.js'
import { formatRecentConversationIndex, getRecentConversations } from './recent.js'
import { MemoryStore, type AppendMessageInput, type Conversation, type StoredMessage } from './store.js'
import {
  MemorySummaryScheduler,
  type ConversationSummarizer,
  type SummarySchedulerOptions
} from './summarize.js'

export const CONVERSATION_LIFETIME_MS = 24 * 60 * 60 * 1000

export interface MemoryServiceOptions {
  growthLlm?: LlmClient
  store?: MemoryStore
  core?: CoreMemory
  summarize: ConversationSummarizer
  idleSummaryMs?: number
  now?: () => number
  onSummaryError?: SummarySchedulerOptions['onError']
}

export interface MemoryInitializationContext {
  core: string
  recent: string
}

export class MemoryService {
  readonly growth?: GrowthService
  readonly store: MemoryStore
  readonly core: CoreMemory
  readonly summaries: MemorySummaryScheduler
  private readonly now: () => number
  private currentId: string | null = null
  private freshStart = false
  private resumedAt = 0
  private initialized = false
  private sessionQueue: Promise<void> = Promise.resolve()

  constructor(options: MemoryServiceOptions) {
    this.store = options.store ?? new MemoryStore()
    if (options.growthLlm) this.growth = new GrowthService(this.store, options.growthLlm)
    this.core = options.core ?? new CoreMemory()
    this.now = options.now ?? Date.now
    this.summaries = new MemorySummaryScheduler(this.store, options.summarize, {
      idleMs: options.idleSummaryMs,
      now: this.now,
      onError: options.onSummaryError
    })
  }

  get currentConversationId(): string | null {
    return this.currentId
  }

  async initialize(): Promise<void> {
    return this.serializeSession(async () => {
      if (this.initialized) return
      await this.core.initialize()
      await this.summaries.recover()
      const active = this.store.getLatestActiveConversation()
      if (!this.freshStart && active && this.now() - active.createdAt < CONVERSATION_LIFETIME_MS) {
        this.currentId = active.id
      }
      this.initialized = true
    })
  }

  async startConversation(): Promise<Conversation> {
    return this.serializeSession(() => this.startConversationInternal())
  }

  async startNewConversation(): Promise<Conversation> {
    await this.initialize()
    return this.serializeSession(async () => {
      const conversation = this.store.createConversation(this.now())
      this.freshStart = false
      this.resumedAt = 0
      this.currentId = conversation.id
      return conversation
    })
  }

  async recordMessage(
    input: Omit<AppendMessageInput, 'conversationId' | 'createdAt'> & { createdAt?: number }
  ): Promise<{ conversation: Conversation; message: StoredMessage }> {
    return this.serializeSession(async () => {
      const conversation = await this.startConversationInternal()
      const message = this.store.appendMessage({
        ...input,
        conversationId: conversation.id,
        createdAt: input.createdAt ?? this.now()
      })
      this.summaries.notifyMessage(conversation.id)
      return { conversation: this.store.getConversation(conversation.id), message }
    })
  }

  async getInitializationContext(conversationId?: string): Promise<MemoryInitializationContext> {
    const [core, recent] = await Promise.all([
      this.core.read(),
      Promise.resolve(getRecentConversations(this.store, {
        now: this.now(),
        currentConversationId: conversationId ?? this.currentId ?? undefined
      }))
    ])
    return {
      core: core.content,
      recent: formatRecentConversationIndex(recent)
    }
  }

  /**
   * 新建一条对话并切换过去，不归档原来的对话（归档要调用模型做总结）。
   * 返回新对话的 ID。
   */
  async openConversation(): Promise<string> {
    return (await this.startNewConversation()).id
  }

  /** 切换到已有对话。显式续聊从切换时重新计算会话时限。 */
  async switchConversation(conversationId: string): Promise<boolean> {
    await this.initialize()
    return this.serializeSession(async () => {
      const conversation = this.store.findConversation(conversationId)
      if (!conversation || conversation.source === 'growth') return false
      // 已归档的对话也可以接着聊：切过去时重新打开它
      if (conversation.status !== 'active') this.store.reopenConversation(conversation.id)
      this.freshStart = false
      this.resumedAt = this.now()
      this.currentId = conversation.id
      return true
    })
  }

  async manageHistory(id: string, action: 'archive' | 'restore' | 'delete'): Promise<boolean> {
    return this.serializeSession(async () => {
      const conversation = this.store.findConversation(id)
      if (!conversation || conversation.source === 'growth') return false
      if (action === 'restore') {
        this.store.reopenConversation(id)
        return true
      }
      if (action === 'delete') {
        if (!this.store.deleteHistoryConversation(id)) return false
        this.summaries.cancel(id)
      } else {
        // 归档只改变状态，已有的闲置总结计划继续执行。
        this.store.closeConversation(id)
      }
      if (this.currentId === id) {
        this.currentId = null
        this.resumedAt = 0
        // 回到首页后首次发送应新建会话，不能写入另一条旧对话。
        this.freshStart = true
      }
      return true
    })
  }

  async close(): Promise<void> {
    try {
      await Promise.all([this.summaries.close(), this.growth?.flush()])
    } finally {
      this.store.close()
    }
  }

  private async startConversationInternal(): Promise<Conversation> {
    if (!this.initialized) {
      await this.core.initialize()
      await this.summaries.recover()
      this.initialized = true
    }

    const current = this.currentId ? this.store.findConversation(this.currentId) : null
    const active = this.freshStart ? null : current?.status === 'active' ? current : this.store.getLatestActiveConversation()
    if (active) {
      if (this.now() - Math.max(active.createdAt, current?.id === active.id ? this.resumedAt : 0) < CONVERSATION_LIFETIME_MS) {
        this.currentId = active.id
        return active
      }
      await this.summaries.closeConversation(active.id)
    }

    const conversation = this.store.createConversation(this.now())
    this.freshStart = false
    this.resumedAt = 0
    this.currentId = conversation.id
    return conversation
  }

  private serializeSession<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.sessionQueue.then(operation, operation)
    this.sessionQueue = result.then(() => undefined, () => undefined)
    return result
  }
}

export * from './core.js'
export * from './media.js'
export * from './recent.js'
export * from './search.js'
export * from './store.js'
export * from './summarize.js'
export * from './tools.js'
