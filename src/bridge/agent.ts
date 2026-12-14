import type { RelayTask } from '../relay/client.js'

/** 本机 Web UI 后端的地址；它只监听本机。 */
export const DEFAULT_AGENT_BASE_URL = 'http://127.0.0.1:3210'

export class AgentError extends Error {
  constructor(readonly status: number, message: string) {
    super(message)
    this.name = 'AgentError'
  }
}

/** 桥接通道一次运行里推给桥接的事件。 */
export type BridgeEvent =
  | { type: 'conversation_started'; conversation_id: string }
  | { type: 'message_delta'; agentId?: string; text: string }
  | { type: 'tool_call'; agentId?: string; callId: string; name: string; args: unknown }
  | { type: 'tool_result'; agentId?: string; callId: string; result: unknown }
  | { type: 'approval_request'; approvalId: string; command: string; cwd: string; risk: string; agentId?: string }
  | { type: 'question_request'; questionId: string; title?: string; questions: unknown }
  | { type: 'run_end'; status: 'done' | 'aborted' | 'error'; conversation_id: string; text: string; message?: string }

export interface RunRequest {
  text: string
  /** 只发给模型的说明，不写入对话记录。 */
  modelNote?: string
  /** 续聊：本机对话 ID。 */
  conversationId?: string
  /** 新会话：新建一条对话。 */
  newConversation?: boolean
}

/**
 * 向本机后端发起一次运行，运行期间的事件通过 `onEvent` 回调；
 * 整个响应读完（收到 `run_end`）后结束。
 */
export async function runAgent(
  baseUrl: string,
  request: RunRequest,
  onEvent: (event: BridgeEvent) => void,
  signal?: AbortSignal
): Promise<void> {
  const body: Record<string, unknown> = { text: request.text }
  if (request.modelNote) body.model_note = request.modelNote
  if (request.newConversation) body.new_conversation = true
  else if (request.conversationId) body.conversation_id = request.conversationId
  const response = await fetch(`${baseUrl}/api/bridge/runs`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal
  })
  if (!response.ok) {
    const error = (await response.json().catch(() => null)) as { error?: string } | null
    throw new AgentError(response.status, error?.error ?? `本机后端返回 HTTP ${response.status}`)
  }
  if (!response.body) throw new AgentError(500, '本机后端没有返回事件流')

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  const dispatch = (block: string): void => {
    let name = ''
    const data: string[] = []
    for (const line of block.split('\n')) {
      if (line.startsWith('event:')) name = line.slice(6).trim()
      else if (line.startsWith('data:')) data.push(line.slice(5).trimStart())
    }
    if (!name || data.length === 0) return
    onEvent({ type: name, ...JSON.parse(data.join('\n')) } as BridgeEvent)
  }
  while (true) {
    const { done, value } = await reader.read()
    buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done }).replace(/\r\n/g, '\n')
    let boundary = buffer.indexOf('\n\n')
    while (boundary !== -1) {
      dispatch(buffer.slice(0, boundary))
      buffer = buffer.slice(boundary + 2)
      boundary = buffer.indexOf('\n\n')
    }
    if (done) break
  }
}

/** 回答桥接通道里的一个审批或提问。 */
export async function answerInteraction(
  baseUrl: string,
  kind: 'approvals' | 'questions',
  body: Record<string, unknown>
): Promise<void> {
  const response = await fetch(`${baseUrl}/api/bridge/${kind}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })
  if (!response.ok) {
    const error = (await response.json().catch(() => null)) as { error?: string } | null
    throw new AgentError(response.status, error?.error ?? `本机后端返回 HTTP ${response.status}`)
  }
}

/** 中止桥接通道里正在运行的任务。 */
export async function stopAgent(baseUrl: string): Promise<void> {
  const response = await fetch(`${baseUrl}/api/bridge/stop`, { method: 'POST' })
  if (!response.ok && response.status !== 404) {
    throw new AgentError(response.status, `本机后端返回 HTTP ${response.status}`)
  }
}

/** 本机后端是否可用，以及它当前是否被别的任务占用。 */
export async function agentStatus(baseUrl: string): Promise<{ ok: true; busy: boolean } | { ok: false }> {
  try {
    const response = await fetch(`${baseUrl}/api/state`, { signal: AbortSignal.timeout(5000) })
    if (!response.ok) return { ok: false }
    const state = (await response.json()) as { running?: boolean; bridge_running?: boolean }
    return { ok: true, busy: Boolean(state.running || state.bridge_running) }
  } catch {
    return { ok: false }
  }
}

/** Relay 的任务附带一个附件的信息，供桥接下载后交给 Agent。 */
export interface Attachment {
  file_id: string
  name: string
  size: number
  content_type: string
  sha256: string
}

export function taskAttachments(task: RelayTask): Attachment[] {
  return task.files.map((file) => ({
    file_id: file.file_id,
    name: file.name,
    size: file.size,
    content_type: file.content_type,
    sha256: file.sha256
  }))
}
