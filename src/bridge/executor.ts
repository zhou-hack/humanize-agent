import { createHash } from 'node:crypto'
import { lstat, mkdir, readFile, realpath, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  RelayClient,
  RelayError,
  type PhoneResponse,
  type RelayFile,
  type RelayTask
} from '../relay/client.js'
import { EditedFiles, shareableFile } from '../relay/edited_files.js'
import type { ComputerSync } from '../relay/computer_sync.js'
import { AgentError, answerInteraction, runAgent, type BridgeEvent } from './agent.js'

/** 每隔多久续租一次；Relay 的任务租约是 120 秒。 */
const LEASE_RENEW_MS = 30_000
/** 等待手机回复期间，每隔多久读取一次回复。 */
const RESPONSE_POLL_MS = 2_000
/** 附件保存在当前工作区的这个子目录下。 */
export const ATTACHMENT_DIRECTORY = 'inbox'
/** 一段文字攒够这么多再发给 Relay，避免逐字发送请求过多。 */
const TEXT_FLUSH_CHARS = 200
const TEXT_FLUSH_MS = 800

export interface TaskExecutorOptions {
  relay: RelayClient
  /** 本机 Web UI 后端的地址。 */
  agentBaseUrl: string
  /** 当前工作区的绝对路径；附件下载到它下面的 inbox/<任务 ID>/。 */
  workspaceDirectory: string
  /** 下载附件；测试时可替换。 */
  download?: (fileId: string) => Promise<{ bytes: Buffer; sha256: string | null }>
  /** 读取要交付的文件（绝对路径）；测试时可替换。 */
  readFile?: (path: string) => Promise<Buffer>
  /** 记下本机对话对应的 Relay 会话，电脑界面续聊时据此把消息同步给手机。 */
  computerSync?: ComputerSync
  syncTarget?: string
  log?: (message: string) => void
}

export interface TaskOutcome {
  status: 'completed' | 'failed' | 'cancelled'
  /** 提交给 Relay 的最终文字。 */
  text: string
  /** 已上传到这个任务的输出文件。 */
  fileIds: string[]
  /** 用户能看懂的失败原因；成功时为空。 */
  reason: string
}

/** 要交付给手机的文件：模型在最终回复里用这样的行列出，每行一个，路径相对于工作区。 */
const DELIVERY_LINE = /^\[交付文件\][ \t]+(\S.*)$/u

/** Relay 侧拒绝继续处理这个任务（租约失效、设备被撤销等）。 */
export class TaskAbandoned extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TaskAbandoned'
  }
}

/** 转发给 Relay 的事件在等待响应期间可能遇到租约失效；这类错误让任务立即停止。 */
function abandoned(error: unknown): error is RelayError {
  return error instanceof RelayError && (error.status === 409 || error.status === 401 || error.status === 404)
}

/**
 * 执行一个 Relay 任务：下载附件 → 交给本机后端运行 → 转发事件与互动 → 提交结果。
 * Relay 侧不再接受这个任务时抛出 TaskAbandoned，调用方停止回报。
 */
export class TaskExecutor {
  private readonly log: (message: string) => void
  private readonly download: (fileId: string) => Promise<{ bytes: Buffer; sha256: string | null }>

  constructor(private readonly options: TaskExecutorOptions) {
    this.log = options.log ?? (() => undefined)
    this.download = options.download ?? ((fileId) => this.options.relay.downloadFile(fileId))
  }

  async execute(task: RelayTask, signal: AbortSignal): Promise<TaskOutcome> {
    const { relay, agentBaseUrl } = this.options
    const taskId = task.task_id

    // 互动请求：本机互动 ID → Relay 事件 ID
    const interactions = new Map<string, number>()
    // 本机提问 ID → 提问的原始内容；手机的回答被拒绝时用它重新发出提问
    const questions = new Map<string, { title?: string; questions: unknown }>()
    const answered = new Set<number>()
    let responseCursor = 0
    let outcome: TaskOutcome = { status: 'failed', text: '', fileIds: [], reason: '任务意外结束' }
    // 模型在最终回复里列出的交付文件（工作区内的相对路径）
    const edits = new EditedFiles()
    const versions = new Map<string, string>()
    let deliverables: string[] = []
    let forwarding: Promise<void> = Promise.resolve()
    let forwardingFailed = false
    // 攒一小段文字再发，避免逐字请求
    let pendingText = ''
    let lastFlushAt = 0

    // Relay 不再接受这个任务时中止本机运行，不让它继续占着本机后端
    const abandon = new AbortController()
    const stopSignal = AbortSignal.any([signal, abandon.signal])
    const giveUp = (error: TaskAbandoned): void => {
      forwardingFailed = true
      this.log(`任务 ${taskId}：${error.message}`)
      abandon.abort()
    }
    const event = async (type: string, payload: Record<string, unknown>): Promise<{ event_id: number; status: string }> => {
      try {
        return await relay.sendEvent(taskId, type, payload)
      } catch (error) {
        if (abandoned(error)) throw new TaskAbandoned(error.message)
        throw error
      }
    }
    const flushText = async (): Promise<void> => {
      const chunk = pendingText
      pendingText = ''
      if (!chunk) return
      await event('message_delta', { text: chunk })
    }

    // 等待手机回复期间定时读取回复；回复到达后交给本机
    const deliverResponses = async (): Promise<void> => {
      let responses: PhoneResponse[]
      try {
        responses = await relay.responses(taskId, responseCursor)
      } catch (error) {
        if (abandoned(error)) throw new TaskAbandoned(error.message)
        throw error
      }
      for (const item of responses) {
        responseCursor = Math.max(responseCursor, item.event_id)
        if (answered.has(item.event_id)) continue
        answered.add(item.event_id)
        const localId = [...interactions.entries()].find(([, eventId]) => eventId === item.request_event_id)?.[0]
        if (localId === undefined) continue
        const { response } = item
        if (response.approved !== undefined) {
          await answerInteraction(agentBaseUrl, 'approvals', { id: localId, approved: response.approved === true })
        } else if (response.dismissed === true) {
          await answerInteraction(agentBaseUrl, 'questions', { id: localId, dismissed: true })
        } else {
          try {
            await answerInteraction(agentBaseUrl, 'questions', { id: localId, answers: response.answers })
          } catch (error) {
            // 本机拒绝了这次回答（格式不对、选项外取值等）：手机看不到错误原因，
            // 把同一个提问重新发一遍并说明原因，等手机重新回答
            const question = questions.get(localId)
            if (!question) throw error
            const { event_id } = await event('question_request', {
              title: [question.title, `上一次的回答未被接受：${error instanceof AgentError ? error.message : '格式不正确'}`].filter(Boolean).join(' · '),
              questions: question.questions
            })
            interactions.set(localId, event_id)
            this.log(`任务 ${taskId}：手机的回答未被接受，已重新发出提问`)
          }
        }
      }
    }

    // 附件下载或校验失败：任务还没开始，直接作为失败结果返回
    let text: string
    let modelNote: string
    try {
      const prompt = this.prompt(task, await this.downloadAttachments(task))
      text = prompt.text
      modelNote = prompt.modelNote
    } catch (error) {
      this.log(`任务 ${taskId}：${describe(error)}`)
      return { status: 'failed', text: '', fileIds: [], reason: describe(error) }
    }

    const pollTimer = setInterval(() => {
      forwarding = forwarding.then(deliverResponses).catch((error: Error) => {
        if (error instanceof TaskAbandoned) {
          giveUp(error as TaskAbandoned)
          return
        }
        // 暂时读不到回复（网络抖动）不影响任务，下一轮再试
        this.log(`任务 ${taskId}：读取手机回复失败：${error.message}`)
      })
    }, RESPONSE_POLL_MS)
    // 长任务定期续租；设备心跳不续租
    const leaseTimer = setInterval(() => {
      forwarding = forwarding.then(async () => { await event('progress', { message: '进行中' }) }).catch((error: Error) => {
        if (error instanceof TaskAbandoned) {
          giveUp(error as TaskAbandoned)
        }
      })
    }, LEASE_RENEW_MS)

    try {
      // 新会话：等本机后端建好对话后，把对话 ID 报告给 Relay，之后的任务才能续聊
      let contextReported = false
      // 续聊的任务已经带着本机对话 ID：先记下对应关系
      if (task.context_id && this.options.syncTarget) this.options.computerSync?.bindConversation(task.context_id, task.session_id, this.options.syncTarget)
      await runAgent(agentBaseUrl, {
        text,
        modelNote,
        ...(task.create_context ? { newConversation: true } : { conversationId: task.context_id ?? undefined })
      }, (incoming: BridgeEvent) => {
        forwarding = forwarding.then(async () => {
          if (forwardingFailed) return
          switch (incoming.type) {
            case 'conversation_started':
              await event('context_created', { context_id: incoming.conversation_id })
              if (this.options.syncTarget) this.options.computerSync?.bindConversation(incoming.conversation_id, task.session_id, this.options.syncTarget)
              contextReported = true
              break
            case 'message_delta':
              pendingText += incoming.text
              if (incoming.agentId && incoming.agentId !== 'lead') break
              if (pendingText.length >= TEXT_FLUSH_CHARS || Date.now() - lastFlushAt >= TEXT_FLUSH_MS) {
                lastFlushAt = Date.now()
                await flushText()
              }
              break
            case 'tool_call':
              edits.called(incoming.agentId, incoming.callId, incoming.name)
              await flushText()
              await event('tool_call', {
                agent_id: incoming.agentId,
                call_id: incoming.callId,
                name: incoming.name,
                args: incoming.args
              })
              break
            case 'tool_result': {
              const file = edits.finished(incoming.agentId, incoming.callId, incoming.result)
              if (file) {
                const key = file.replaceAll('\\', '/')
                versions.delete(key)
                try {
                  const bytes = await this.deliveryBytes(file)
                  versions.set(key, createHash('sha256').update(bytes).digest('hex'))
                } catch {
                  // 不可交付的编辑不影响对话。
                }
              }
              await event('tool_result', { agent_id: incoming.agentId, call_id: incoming.callId, result: incoming.result })
              break
            }
            case 'approval_request': {
              const { event_id } = await event('approval_request', {
                command: incoming.command,
                cwd: incoming.cwd,
                risk: incoming.risk
              })
              interactions.set(incoming.approvalId, event_id)
              break
            }
            case 'question_request': {
              const { event_id } = await event('question_request', {
                ...(incoming.title ? { title: incoming.title } : {}),
                questions: incoming.questions
              })
              interactions.set(incoming.questionId, event_id)
              questions.set(incoming.questionId, { ...(incoming.title ? { title: incoming.title } : {}), questions: incoming.questions })
              break
            }
            case 'run_end': {
              await flushText()
              if (incoming.status === 'done') {
                // 模型用 [交付文件] 行列出要交给手机的文件；这些行不放进最终文字
                const deliverable = splitDeliverables(incoming.text)
                outcome = { status: 'completed', text: deliverable.text, fileIds: [], reason: '' }
                deliverables = deliverable.files
              } else if (incoming.status === 'aborted') {
                outcome = { status: 'cancelled', text: incoming.text, fileIds: [], reason: '' }
              } else {
                outcome = { status: 'failed', text: '', fileIds: [], reason: incoming.message || '执行失败' }
              }
              break
            }
          }
        }).catch((error: unknown) => {
          if (error instanceof TaskAbandoned) {
            giveUp(error)
            return
          }
          // 单个事件没发出去（网络抖动）不终止任务：最终结果仍会提交
          this.log(`任务 ${taskId}：上报事件失败：${error instanceof Error ? error.message : String(error)}`)
        })
      }, stopSignal)
      await forwarding
      if (task.create_context && !contextReported) {
        // 对话 ID 没能上报：这次的结果照常提交，但 Relay 上这个会话没有绑定对话，后续任务无法续聊
        if (forwardingFailed) throw new TaskAbandoned('任务已被 Relay 结束')
        this.log(`任务 ${taskId}：没能向 Relay 上报新建的对话，这个会话之后的任务将无法续聊`)
      }
    } catch (error) {
      if (error instanceof TaskAbandoned || forwardingFailed) throw new TaskAbandoned('任务已被 Relay 结束')
      outcome = { status: 'failed', text: '', fileIds: [], reason: describe(error) }
    } finally {
      clearInterval(pollTimer)
      clearInterval(leaseTimer)
    }
    if (forwardingFailed) throw new TaskAbandoned('任务已被 Relay 结束')
    if (outcome.status === 'completed' && deliverables.length > 0) {
      // 交付文件先上传，拿到 file_id 后才能在结果里引用
      const uploaded = await this.uploadDeliverables(task, deliverables, versions)
      outcome.fileIds = uploaded.fileIds
      outcome.text += uploaded.note
    }
    return outcome
  }

  /** 下载任务附件到工作区的 inbox/<任务 ID>/，校验 SHA-256；返回相对路径。 */
  private async downloadAttachments(task: RelayTask): Promise<string[]> {
    if (task.files.length === 0) return []
    if (!/^[a-z0-9_-]+$/iu.test(task.task_id)) throw new Error('任务编号无效')
    let directory = await realpath(this.options.workspaceDirectory)
    for (const part of [ATTACHMENT_DIRECTORY, task.task_id]) {
      directory = path.join(directory, part)
      await mkdir(directory, { recursive: true })
      if (await realpath(directory) !== directory || !(await lstat(directory)).isDirectory()) throw new Error('附件目录无效')
    }
    const saved: string[] = []
    for (const file of task.files) {
      saved.push(await this.saveAttachment(file, directory))
    }
    return saved
  }

  private async saveAttachment(file: RelayFile, directory: string): Promise<string> {
    if (file.expired) throw new Error(`附件「${file.name}」已在 Relay 上过期，请重新上传`)
    const name = sanitize(file.name)
    let target = path.join(directory, name)
    if (!target.startsWith(directory + path.sep)) throw new Error(`附件文件名无效：${file.name}`)
    const { bytes } = await this.download(file.file_id)
    if (bytes.length > MAX_ATTACHMENT_BYTES) throw new Error(`附件「${file.name}」超过大小限制`)
    const digest = createHash('sha256').update(bytes).digest('hex')
    if (file.sha256 && digest !== file.sha256) throw new Error(`附件「${file.name}」校验失败，请重新上传`)
    for (let i = 1; ; i++) {
      try {
        await writeFile(target, bytes, { flag: 'wx' })
        break
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST' || i >= 100) throw error
        target = path.join(directory, i + '-' + name)
      }
    }
    // 交给模型的路径统一用正斜杠，与文件工具的相对路径写法一致
    return [ATTACHMENT_DIRECTORY, path.basename(directory), path.basename(target)].join('/')
  }

  private async deliveryBytes(file: string): Promise<Buffer> {
    const checked = await shareableFile(this.options.workspaceDirectory, file)
    if (!checked || checked.stat.size > MAX_ATTACHMENT_BYTES) throw new Error('文件受限或过大')
    const bytes = await (this.options.readFile ?? readFile)(checked.full)
    const after = await shareableFile(this.options.workspaceDirectory, file)
    if (!after || after.stat.ino !== checked.stat.ino || bytes.length !== checked.stat.size ||
        after.stat.ctimeMs !== checked.stat.ctimeMs) throw new Error('文件已变更')
    return bytes
  }

  private async uploadDeliverables(task: RelayTask, files: string[], versions: Map<string, string>) {
    const fileIds: string[] = []
    let failed = 0
    for (const relative of files) {
      try {
        const digest = versions.get(relative)
        if (!digest) throw new Error('本轮没有成功编辑')
        const bytes = await this.deliveryBytes(relative)
        if (createHash('sha256').update(bytes).digest('hex') !== digest) throw new Error('版本已变更')
        fileIds.push((await this.options.relay.uploadFile(task.task_id, path.basename(relative), contentType(relative), bytes)).file_id)
      } catch (error) {
        if (error instanceof RelayError && (error.status === 409 || error.status === 401 || error.status === 404)) throw error
        failed++
      }
    }
    return { fileIds, note: failed ? '\n\n有 ' + failed + ' 个文件未交付，请检查本轮编辑记录、文件版本、大小或网络。' : '' }
  }

  /** 任务说明：手机发来的摘要或完整上下文，加上附件在本机工作区里的位置。 */
  /**
   * 拆出两段内容：`text` 是用户的原话，写进对话记录并显示在界面上；
   * `modelNote` 是只发给模型的说明（之前的对话、附件位置、怎样交付文件），不写入对话记录。
   */
  private prompt(task: RelayTask, attachments: string[]): { text: string; modelNote: string } {
    const header = task.context_format === 'full'
      ? '以下是用户在手机上与另一个 AI 的完整对话记录，请在此基础上继续处理最后的要求。\n\n'
      : ''
    const files = attachments.length === 0
      ? ''
      : `\n\n[附件已下载到当前工作区：\n${attachments.map((item) => `- ${item}`).join('\n')}\n可直接读取。]`
    return { text: task.prompt, modelNote: `${header}${files}${DELIVERY_NOTE}` }
  }
}

/** 单个附件或交付文件的大小上限，与 Relay 一致。 */
const MAX_ATTACHMENT_BYTES = 16 * 1024 * 1024

/**
 * 告诉模型怎样交付文件：用户在手机上看不到电脑的屏幕，文件要显式标出来才会传回去。
 */
const DELIVERY_NOTE = [
  '',
  '',
  '[本次任务来自用户的手机。最终回复会原样显示在手机上，请直接写结论，不要提到这段说明。]',
  '[如果任务要求生成或修改文件，用 edit_file 在当前工作区编辑要交付的文件（仅支持本轮成功改动且不超过 16 MiB 的文件），并在最终回复的末尾，',
  '每个文件单独一行写出：[交付文件] 文件在工作区内的相对路径。没有需要交付的文件就不要写这种行。]'
].join('\n')

/**
 * 从最终回复里取出要交付的文件（工作区内的相对路径），返回去掉这些行之后的文字。
 * 超出工作区的路径会被忽略。
 */
export function splitDeliverables(text: string): { text: string; files: string[] } {
  const files: string[] = []
  const lines = text.trimEnd().split(/\r?\n/u)
  let fence = ''
  let start = lines.length
  for (const [i, line] of lines.entries()) {
    const marker = /^ {0,3}(\x60{3,}|~{3,})(.*)$/u.exec(line)
    if (marker && !fence) fence = marker[1]!
    else if (marker && marker[1]!.startsWith(fence) && !marker[2]!.trim()) fence = ''
    if (fence || !DELIVERY_LINE.test(line)) start = i + 1
  }
  for (const line of lines.slice(start)) {
    const relative = DELIVERY_LINE.exec(line)![1]!.trim().replaceAll('\\', '/').replace(/^\.\//u, '')
    if (isInsideWorkspace(relative) && !relative.split('/').includes('..')) files.push(relative)
  }
  return { text: lines.slice(0, start).join('\n').trimEnd(), files: [...new Set(files)] }
}

/** 相对路径，且停留在工作区内（不以 ../ 开头，不是绝对路径）。 */
function isInsideWorkspace(relative: string): boolean {
  return relative !== '' && relative !== '.' && relative !== '..'
    && !relative.startsWith('../') && !path.posix.isAbsolute(relative) && !/^[a-zA-Z]:/u.test(relative)
}

function contentType(name: string): string {
  const extension = path.extname(name).toLowerCase()
  const types: Record<string, string> = {
    '.txt': 'text/plain', '.md': 'text/markdown', '.csv': 'text/csv', '.json': 'application/json',
    '.html': 'text/html', '.pdf': 'application/pdf', '.png': 'image/png', '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    '.zip': 'application/zip'
  }
  return types[extension] ?? 'application/octet-stream'
}

function sanitize(name: string): string {
  // 只保留文件名部分，并去掉 Windows 不允许的字符
  const base = name.replaceAll('\\', '/').split('/').pop() ?? 'attachment.bin'
  const cleaned = base.replace(/[<>:"|?*\u0000-\u001f]/gu, '_').replace(/[. ]+$/u, '').trim()
  return cleaned || 'attachment.bin'
}

function describe(error: unknown): string {
  if (error instanceof Error) {
    // fetch 因为中止而抛出的错误不必展示给用户
    if (error.name === 'AbortError') return '任务已中止'
    return error.message
  }
  return String(error)
}
