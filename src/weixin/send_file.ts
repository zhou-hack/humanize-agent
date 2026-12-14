import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { posix } from 'node:path'
import { ToolError } from '../tools/tool_calling/errors.js'
import { createWorkspace, resolveWorkspaceFile } from '../tools/tool_calling/file_tools/workspace.js'
import { LoginExpired, type MediaKind } from './ilink.js'
export type SendAttachment = (name: string, bytes: Buffer, kind?: MediaKind) => Promise<void>

const LIMIT = 20 * 1024 * 1024

export function parseFileRequest(text: string): string | undefined {
  const match = /^\/(?:发文件|file)(?:[ \t]+([^\r\n]*))?$/iu.exec(text.trim())
  return match ? (match[1] ?? '').trim() : undefined
}

export async function sendRequestedFile(
  input: string, directory: () => string, signal: AbortSignal, send?: SendAttachment
): Promise<string> {
  if (!input) return '用法：/发文件 工作区相对路径，例如 /发文件 123.txt'
  if (!send) return '当前连接不能发送微信附件。'
  try {
    signal.throwIfAborted()
    const workspace = await createWorkspace(directory())
    const file = await resolveWorkspaceFile(workspace, input)
    // 旧版仅在微信收件目录第一层给文件名加 UUID，其他路径保留完整原名。
    const stored = posix.basename(file.relativePath)
    const name = posix.dirname(file.relativePath) === 'inbox/weixin'
      ? stored.replace(/^[\da-f]{8}-[\da-f]{4}-4[\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}-(?=.)/iu, '')
      : stored
    if ([...file.relativePath.split('/'), name].some(part =>
      /^(?:\.env(?:\..*)?|\.git|\.ssh|credentials?|secrets?|llm-settings\.json|llm-profiles\.json|search-settings\.json|weixin\.json)$/iu.test(part)
      || /\.(?:pem|key|pfx|p12|db|sqlite3?)(?:[-.].*)?$/iu.test(part))) {
      return '这个路径可能包含凭证或本机数据，不能通过微信发送。'
    }
    if (file.size > LIMIT) return '文件超过 20 MiB，不能作为微信附件发送。'
    const handle = await open(file.absolutePath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0))
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.size > LIMIT) return '仅支持不超过 20 MiB 的普通文件。'
      const bytes = Buffer.alloc(stat.size + 1)
      let length = 0
      while (length < bytes.length) {
        signal.throwIfAborted()
        const { bytesRead } = await handle.read(bytes, length, bytes.length - length, length)
        if (!bytesRead) break
        length += bytesRead
      }
      if (length !== stat.size || (await handle.stat()).mtimeMs !== stat.mtimeMs) {
        return '文件正在变动，请保存后再发送。'
      }
      signal.throwIfAborted()
      const contents = bytes.subarray(0, length)
      await send(name, contents)
      return '已发送附件：' + name
    } finally {
      await handle.close()
    }
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof LoginExpired) throw error
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return '没有找到该工作区文件，请核对路径。'
    if (error instanceof ToolError) return error.message
    return '未能确认微信附件送达，请先查看聊天记录，再决定是否重试。'
  }
}
