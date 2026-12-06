import type { WriteLock } from './write_lock.js'

export type ToolEffect = 'read' | 'write' | 'send'

export type ToolErrorCode =
  | 'unknown_tool'
  | 'invalid_args'
  | 'not_found'
  | 'limit_exceeded'
  | 'forbidden'
  | 'sensitive'
  | 'timeout'
  | 'conflict'
  | 'unsupported_file'
  | 'internal'

export interface ToolContext {
  conversationId: string
  imageIds: string[]
  untrustedSeen: boolean
  onApprovalStart?: () => void
  onApprovalEnd?: () => void
  /** 发起本次运行的 Agent：主管为 'lead'，成员为成员 id。 */
  agentId?: string
  /** 本次运行的取消信号；排队等待写锁的写操作在取消后不再执行。 */
  signal?: AbortSignal
}

export interface ToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
  effect: ToolEffect
  timeoutMs?: number
  untrustedResult?: boolean
  handler: (args: unknown, ctx: ToolContext) => Promise<unknown>
}

export interface ToolCall {
  id: string
  name: string
  arguments: unknown
}

export type ToolResult =
  | { ok: true; data: unknown; truncated?: boolean }
  | {
      ok: false
      error: { code: ToolErrorCode; message: string; retryable: boolean }
    }

export interface ToolExecutorOptions {
  timeoutMs?: number
  maxResultChars?: number
  /** 注入后写操作与其它执行器全局串行；不传则使用执行器私有的锁。 */
  writeLock?: WriteLock
}
