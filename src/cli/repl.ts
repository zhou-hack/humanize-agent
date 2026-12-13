import { createInterface } from 'node:readline'
import type { AgentEvent } from '../agent/index.js'
import type { AskUserHandler, AskUserQuestion, AskUserValue, CommandApprovalHandler } from '../tools/tool_calling/index.js'
import type { CliSession, CliSnapshot } from './session.js'

const HELP = `命令：
/help 查看帮助
/cd <路径> 切换工作区（目录必须已存在），无参显示当前工作区
/permission [workspace|approval] 无参切换，带参设置权限；open 暂未开放
/exit 退出
运行中按 Ctrl+C 取消当前请求。
`

export type ReplSession = Pick<CliSession, 'run' | 'snapshot' | 'cd' | 'setPermission' | 'close'>
  & Partial<Pick<CliSession, 'setTeamMode' | 'postTeamMessage' | 'teamChannel'>>

export interface ReplOptions {
  createSession: (
    requestApproval: CommandApprovalHandler,
    askUser: AskUserHandler
  ) => ReplSession | Promise<ReplSession>
  input: NodeJS.ReadableStream
  output: NodeJS.WritableStream
  error?: NodeJS.WritableStream
  terminal?: boolean
}

interface LineWaiter {
  resolve: (line: string | null) => void
  onAbort: () => void
}

class LineQueue {
  private readonly lines: string[] = []
  private readonly waiters: LineWaiter[] = []
  private closed = false

  push(line: string): void {
    const waiter = this.waiters.shift()
    if (waiter) {
      waiter.resolve(line)
    } else {
      this.lines.push(line)
    }
  }

  next(signal?: AbortSignal): Promise<string | null> {
    const line = this.lines.shift()
    if (line !== undefined) return Promise.resolve(line)
    if (this.closed || signal?.aborted) return Promise.resolve(null)

    return new Promise((resolve) => {
      let waiter: LineWaiter
      const cleanup = (): void => {
        signal?.removeEventListener('abort', waiter.onAbort)
      }
      waiter = {
        resolve: (nextLine) => {
          cleanup()
          resolve(nextLine)
        },
        onAbort: () => {
          const index = this.waiters.indexOf(waiter)
          if (index >= 0) this.waiters.splice(index, 1)
          cleanup()
          resolve(null)
        }
      }
      this.waiters.push(waiter)
      signal?.addEventListener('abort', waiter.onAbort, { once: true })
    })
  }

  close(): void {
    this.closed = true
    for (const waiter of this.waiters.splice(0)) {
      waiter.resolve(null)
    }
  }
}

export async function runRepl(options: ReplOptions): Promise<void> {
  const output = options.output
  const errorOutput = options.error ?? options.output
  const readline = createInterface({
    input: options.input,
    output,
    terminal: options.terminal ?? false
  })
  const queue = new LineQueue()
  let activeController: AbortController | null = null
  let closed = false

  const onLine = (line: string): void => queue.push(line)
  const onSigint = (): void => {
    if (activeController) {
      activeController.abort()
    } else {
      readline.close()
    }
  }
  const onClose = (): void => {
    closed = true
    queue.close()
    if (options.terminal) activeController?.abort()
  }
  readline.on('line', onLine)
  readline.on('SIGINT', onSigint)
  readline.on('close', onClose)
  readline.setPrompt('> ')

  let session: ReplSession | undefined

  /* 暂停频道转发
  // 多 Agent 模式下、任务运行中：以 @ 开头的输入直接发到频道，不等任务结束。
  // 不以 @ 开头的输入照旧：等任务结束后作为下一条消息发给主管。
  const tryPostToChannel = (raw: string): boolean => {
    if (!activeController || !raw.startsWith('@') || !session?.postTeamMessage) return false
    try {
      const { roles } = session.postTeamMessage(raw)
      output.write(`已发到频道 → ${roles.join('、')}\n`)
    } catch (error) {
      writeError(errorOutput, error)
    }
    if (!closed) readline.prompt()
    return true
  }
  const nextLine = async (signal?: AbortSignal): Promise<string | null> => {
    while (true) {
      const next = await queue.next(signal)
      if (next === null || !tryPostToChannel(next.trim())) return next
    }
  }
  */
  const nextLine = (signal?: AbortSignal) => queue.next(signal)

  const requestApproval: CommandApprovalHandler = async ({ command, cwd, risk }) => {
    output.write(`审批请求\n命令: ${command}\n目录: ${cwd}\n`)
    if (risk === 'destructive') {
      output.write('高风险：可能删除、移动或重命名文件，请核对命令和目录。\n')
    }
    output.write('允许执行？输入 y/yes 批准，其他输入拒绝：\n')
    const answer = await nextLine(activeController?.signal)
    const normalized = answer?.trim().toLowerCase()
    return normalized === 'y' || normalized === 'yes'
  }

  const askUser: AskUserHandler = async ({ title, questions }) => {
    output.write(`\n提问${title ? `：${title}` : ''}（输入 /skip 跳过全部问题）\n`)
    const answers: { id: string; value: AskUserValue }[] = []
    for (const question of questions) {
      writeQuestion(output, question)
      while (true) {
        const line = await nextLine(activeController?.signal)
        if (line === null || line.trim() === '/skip') return { status: 'dismissed' }
        const parsed = parseCliAnswer(question, line)
        if (parsed.ok) {
          answers.push({ id: question.id, value: parsed.value })
          break
        }
        output.write(`${parsed.message}\n`)
      }
    }
    return { status: 'answered', answers }
  }

  try {
    session = await options.createSession(requestApproval, askUser)
    output.write(`humanize-agent CLI\n${HELP}`)
    writeSnapshot(output, session.snapshot())
    if (!closed) readline.prompt()

    while (true) {
      const line = await nextLine()
      if (line === null) break
      const text = line.trim()
      if (!text) {
        if (!closed) readline.prompt()
        continue
      }
      if (text === '/exit') break
      if (text === '/help') {
        output.write(HELP)
        if (!closed) readline.prompt()
        continue
      }
      if (text === '/cd' || text.startsWith('/cd ')) {
        try {
          const directory = text.slice('/cd'.length).trim()
          const snapshot = directory ? await session.cd(directory) : session.snapshot()
          writeSnapshot(output, snapshot)
        } catch (error) {
          writeError(errorOutput, error)
        }
        if (!closed) readline.prompt()
        continue
      }
      if (text === '/permission' || text.startsWith('/permission ')) {
        try {
          const mode = text.slice('/permission'.length).trim()
          const snapshot = await session.setPermission(mode || undefined)
          output.write(`权限: ${snapshot.permission}\n`)
        } catch (error) {
          writeError(errorOutput, error)
        }
        if (!closed) readline.prompt()
        continue
      }

      if (text === '/team' || text.startsWith('/team ')) {
        output.write('多 Agent 模式已暂停\n')
        /*
        try {
          const arg = text.slice('/team'.length).trim()
          if (!session.setTeamMode) throw new Error('当前会话不支持多 Agent 模式')
          const snapshot = await session.setTeamMode(arg === 'on' ? true : arg === 'off' ? false : undefined)
          output.write(`模式: ${snapshot.teamMode ? '多 Agent' : '单 Agent'}\n`)
        } catch (error) {
          writeError(errorOutput, error)
        }
        */
        if (!closed) readline.prompt()
        continue
      }

      const controller = new AbortController()
      activeController = controller
      const toolNames = new Map<string, string>()
      let textOpen = false

      const closeText = (): void => {
        if (!textOpen) return
        output.write('\n')
        textOpen = false
      }
      const writeTool = (text: string): void => {
        closeText()
        output.write(`工具: ${text}\n`)
      }
      // 团队事件的成员名：CLI 先只做最简展示，按「[成员名]」前缀区分
      const roles = new Map<string, string>()
      const writeMember = (agentId: string, text: string): void => {
        closeText()
        output.write(`[${roles.get(agentId) ?? agentId}] ${text}\n`)
      }
      const onEvent = (event: AgentEvent): void => {
        if (event.type === 'agent_spawned') {
          roles.set(event.agentId, event.role)
          writeMember(event.agentId, `已派活（${event.model}）`)
          return
        }
        if (event.type === 'agent_status') {
          if (event.status === 'done' || event.status === 'blocked' || event.status === 'failed' || event.status === 'cancelled') {
            writeMember(event.agentId, `结束：${event.status}`)
          }
          return
        }
        if (event.type === 'stall_alert') {
          writeMember(event.agentId, `疑似卡住：${event.reasons.join('；')}`)
          return
        }
        if (event.type === 'agent_review') {
          writeMember(event.agentId, `评价：${event.accepted ? '验收' : '驳回'} ${event.score}/5 · ${event.taskTag}${event.lesson ? `：${event.lesson}` : ''}`)
          return
        }
        if (event.type === 'intervention') {
          writeMember(event.agentId, `主管介入（${event.mode}）：${event.summary}`)
          return
        }
        if (event.type === 'team_message') {
          const { from, kind, content, to } = event.message
          if (kind === 'report' || kind === 'ask') {
            writeMember(from, `${kind === 'report' ? '交付' : '求助'}：${content}`)
          } else if (from === 'lead' && kind === 'chat') {
            output.write(`${to === 'all' ? '[群聊 · 主管]' : `[主管 → ${roles.get(to[0] ?? '') ?? to[0]}]`} ${content}\n`)
          } else if (from !== 'user' && kind === 'chat') {
            output.write(`[频道 · ${roles.get(from) ?? from}] ${content}\n`)
          }
          return
        }
        if (event.type === 'thinking_delta') return
        if (event.type === 'context_compacting') {
          writeTool('上下文接近上限，正在压缩较早的对话…')
          return
        }
        if (event.type === 'context_compacted') {
          writeTool(`上下文已压缩（约 ${event.before} → ${event.after} tokens）`)
          return
        }
        if (event.type === 'text_delta') {
          if (event.agentId !== 'lead') {
            writeMember(event.agentId, event.text.trim())
            return
          }
          if (!textOpen) {
            output.write('助手: ')
            textOpen = true
          }
          output.write(event.text)
          return
        }
        if (event.type === 'llm_speed') return
        if (event.type === 'tool_call') {
          toolNames.set(event.call.id, event.call.name)
          if (event.agentId !== 'lead') {
            writeMember(event.agentId, `工具 ${event.call.name} 开始`)
            return
          }
          writeTool(`${event.call.name} 开始`)
          return
        }
        if (event.type !== 'tool_result') return
        const name = toolNames.get(event.toolUseId) ?? event.toolUseId
        if (event.agentId !== 'lead') {
          writeMember(event.agentId, `工具 ${name} ${event.result.ok ? '成功' : '失败'}`)
          return
        }
        writeTool(`${name} ${event.result.ok ? '成功' : '失败'}`)
      }

      try {
        const result = await session.run({ text, signal: controller.signal, onEvent })
        closeText()
        if (result.truncated) {
          errorOutput.write('警告：回答可能被截断\n')
        }
      } catch (error) {
        const wasAborted = controller.signal.aborted
        if (!wasAborted) controller.abort()
        closeText()
        if (wasAborted) {
          output.write('已取消当前请求\n')
        } else {
          writeError(errorOutput, error)
        }
      } finally {
        activeController = null
      }

      if (!closed) readline.prompt()
    }
  } finally {
    readline.removeListener('line', onLine)
    readline.removeListener('SIGINT', onSigint)
    readline.removeListener('close', onClose)
    if (!closed) readline.close()
    queue.close()
    await session?.close()
  }
}

function writeQuestion(output: NodeJS.WritableStream, question: AskUserQuestion): void {
  const required = question.required === false ? '（可选，直接回车跳过）' : ''
  output.write(`\n${question.question}${required}\n`)
  if (question.type === 'boolean') {
    output.write('输入 y/yes 或 n/no：\n')
    return
  }
  if (question.type === 'text') {
    output.write(`${question.placeholder ? `${question.placeholder}\n` : ''}输入内容：\n`)
    return
  }
  for (const [index, option] of (question.options ?? []).entries()) {
    output.write(`  ${index + 1}. ${option.label}${option.description ? ` - ${option.description}` : ''}\n`)
  }
  const other = question.allow_other ? '，或直接输入其他答案' : ''
  output.write(question.type === 'single'
    ? `输入编号${other}：\n`
    : `输入编号（多个用逗号分隔）${other}：\n`)
}

type CliAnswer = { ok: true; value: AskUserValue } | { ok: false; message: string }

function parseCliAnswer(question: AskUserQuestion, line: string): CliAnswer {
  const text = line.trim()
  const optional = question.required === false
  if (!text) {
    return optional ? { ok: true, value: null } : { ok: false, message: '该问题必须回答，请重新输入：' }
  }
  if (question.type === 'text') return { ok: true, value: text }
  if (question.type === 'boolean') {
    const normalized = text.toLowerCase()
    if (['y', 'yes', '是'].includes(normalized)) return { ok: true, value: true }
    if (['n', 'no', '否'].includes(normalized)) return { ok: true, value: false }
    return { ok: false, message: '请输入 y/yes 或 n/no：' }
  }

  const options = question.options ?? []
  const resolve = (token: string): string | undefined => {
    if (/^\d+$/.test(token)) return options[Number(token) - 1]?.label
    return question.allow_other ? token : undefined
  }
  if (question.type === 'single') {
    const value = resolve(text)
    return value === undefined
      ? { ok: false, message: `请输入 1-${options.length} 的编号：` }
      : { ok: true, value }
  }

  const tokens = /^[\d\s,，]+$/.test(text)
    ? text.split(/[\s,，]+/).filter(Boolean)
    : [text]
  const values = tokens.map(resolve)
  if (values.some((value) => value === undefined)) {
    return { ok: false, message: `请输入 1-${options.length} 的编号，多个用逗号分隔：` }
  }
  return { ok: true, value: values as string[] }
}

function writeSnapshot(output: NodeJS.WritableStream, snapshot: CliSnapshot): void {
  output.write(`工作区: ${snapshot.workspace.current_directory}\n`)
  output.write(`权限: ${snapshot.permission}\n`)
  output.write(`模式: ${snapshot.teamMode ? '多 Agent' : '单 Agent'}\n`)
}

function writeError(output: NodeJS.WritableStream, error: unknown): void {
  const message = error instanceof Error ? error.message : '未知错误'
  output.write(`错误：${message}\n`)
}
