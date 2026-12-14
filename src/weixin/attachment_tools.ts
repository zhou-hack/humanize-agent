import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { ToolError } from '../tools/tool_calling/errors.js'
import { createWorkspace, resolveWorkspaceDestination } from '../tools/tool_calling/file_tools/workspace.js'
import type { ToolDefinition } from '../tools/tool_calling/types.js'
import { sendRequestedFile, type SendAttachment } from './send_file.js'

const returnFile = /发(?:送)?给我|发我(?:一下|一份)?|(?:发|传)(?:回|过来)|(?:作为|以)附件(?:回复|发送)|(?:send|attach)\b[^\r\n]{0,100}\b(?:to me|back)\b/iu
const negative = /(?:不需要|不用|不要|别|无需|禁止|不能|暂不)[^，。！？,!?\r\n]{0,8}(?:发|传|attach|send)|\b(?:don't|do not|never)\s+(?:send|attach)\b/iu
const createFile = /(?:建(?:立|个)?|创建|新建|生成|写(?:个|一份)?)[^。！？\r\n]{0,24}文件|\b(?:create|make|write)\b[^.?!\r\n]{0,60}\bfile\b/iu

function key(path: string): string {
  const value = path.replaceAll('\\', '/').split('/').filter(part => part !== '.').join('/')
  return process.platform === 'win32' ? value.toLowerCase() : value
}

function namesPath(text: string, path: string): boolean {
  const literal = key(path).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  // 不把同名文件、后缀相同的路径或目录内另一份文件算成点名。
  const boundaryBefore = '(?:^|[\\s`"“‘「『（(：:]|(?:把|将|发我|给我|文件))'
  const boundaryAfter = '(?=$|[\\s`"”’」』）)，。！？,;；!?]|(?:发|传)(?:送)?(?:给我|回来|过来))'
  return new RegExp(boundaryBefore + '(?:\\./)?' + literal + boundaryAfter, 'u').test(key(text))
}

export function createAttachmentTools(
  text: string, directory: string, signal: AbortSignal, sendAttachment: SendAttachment
): ToolDefinition[] {
  // 引用里的示例或文件内容不算用户的发送请求。
  const intent = text.replace(/「[^」]*」|『[^』]*』|“[^”]*”|"[^"\r\n]*"|`[^`]*`/gu, ' ')
  if (!returnFile.test(intent) || negative.test(intent)) return []
  const created = new Map<string, string>()
  let attempted = false
  const pathParam = { type: 'string', minLength: 1, maxLength: 4096 }
  const tools: ToolDefinition[] = [{
    name: 'send_weixin_file',
    description: '将工作区里的一个文件作为微信附件发回当前绑定用户。仅用于本轮用户点名的文件，或本轮用 create_weixin_file 创建的文件。传入工作区相对路径。成功后不要重复发送。',
    parameters: { type: 'object', properties: { path: pathParam }, required: ['path'], additionalProperties: false },
    effect: 'send',
    timeoutMs: 85000,
    handler: async (args, ctx) => {
      const { path } = args as { path: string }
      signal.throwIfAborted()
      if (attempted) throw new ToolError('conflict', '本轮已尝试发送附件，请勿重复发送。')
      const explicit = namesPath(text, path)
      const expected = created.get(key(path))
      if (!explicit && (!expected || ctx.untrustedSeen)) {
        throw new ToolError('forbidden', '请让用户明确指定要发送的文件路径。')
      }
      let sent = false
      const message = await sendRequestedFile(path, () => directory, signal, async (name, bytes) => {
        attempted = true
        await sendAttachment(name, bytes)
        sent = true
      }, explicit ? undefined : expected)
      if (!sent) throw new ToolError('forbidden', message)
      return { sent: true, message }
    }
  }]
  if (createFile.test(intent)) tools.push({
    name: 'create_weixin_file',
    description: '在当前工作区创建新 UTF-8 文本文件作为本轮附件。不得覆盖已有文件。创建成功后用 send_weixin_file 把它发给用户。',
    parameters: {
      type: 'object', properties: { path: pathParam, content: { type: 'string', maxLength: 1048576 } },
      required: ['path', 'content'], additionalProperties: false
    },
    effect: 'write',
    handler: async (args) => {
      const { path, content } = args as { path: string; content: string }
      const workspace = await createWorkspace(directory)
      const file = await resolveWorkspaceDestination(workspace, path)
      const data = Buffer.from(content, 'utf8')
      if (data.length > 1024 * 1024) throw new ToolError('limit_exceeded', '新建文本不能超过 1 MiB。')
      signal.throwIfAborted()
      try {
        await writeFile(file.absolutePath, data, { flag: 'wx', mode: 0o600 })
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') {
          throw new ToolError('conflict', '文件已存在，请选择新文件名，不要覆盖。')
        }
        throw error
      }
      created.set(key(file.relativePath), createHash('sha256').update(data).digest('hex'))
      return { path: file.relativePath, created: true }
    }
  })
  return tools
}
