import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { ToolError } from '../tools/tool_calling/errors.js'
import { createWorkspace, resolveWorkspaceDestination } from '../tools/tool_calling/file_tools/workspace.js'
import type { ToolDefinition } from '../tools/tool_calling/types.js'
import { sendRequestedFile, type SendAttachment } from './send_file.js'

export interface AttachmentCandidate { path: string; hash: string }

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
  text: string, directory: string, signal: AbortSignal, sendAttachment: SendAttachment,
  previous: readonly AttachmentCandidate[] = [], created = new Map<string, AttachmentCandidate>()
): ToolDefinition[] {
  // 引用里的示例或文件内容不算用户的发送请求。
  const intent = text.replace(/「[^」]*」|『[^』]*』|“[^”]*”|"[^"\r\n]*"|`[^`]*`/gu, ' ')
  const canSend = !negative.test(intent.replace(/能不能|可不可以|行不行/gu, ' ')) && (returnFile.test(intent) || /^(?:请\s*)?(?:发(?:送)?|传)\s+\S/iu.test(text.trim()))
  const candidates = () => new Map([...previous.map(file => [key(file.path), file] as const), ...created])
  let attempted = false
  const pathParam = { type: 'string', minLength: 1, maxLength: 4096 }
  const tools: ToolDefinition[] = [{
    name: 'send_weixin_file',
    description: '用户本轮明确要求时，把文件作为微信附件发回给本人。用户点名时传工作区相对路径；用户说把刚才那个发给我时可省略 path，由服务端确认当前或上一轮唯一已知的文件。不要猜测文件，不要重复发送。',
    parameters: { type: 'object', properties: { path: pathParam }, additionalProperties: false },
    effect: 'send',
    timeoutMs: 85000,
    handler: async (args, ctx) => {
      let { path } = args as { path?: string }
      signal.throwIfAborted()
      if (!canSend) throw new ToolError('forbidden', '本轮没有明确要求发送附件，不会发送。')
      if (attempted) throw new ToolError('conflict', '本轮已尝试发送附件，请勿重复发送。')
      const explicit = path !== undefined && namesPath(text, path)
      const files = candidates()
      const candidate = files.size === 1 ? files.values().next().value : undefined
      if (!explicit) {
        if (!candidate || (path !== undefined && key(path) !== key(candidate.path)) || ctx.untrustedSeen) {
          throw new ToolError('forbidden', '无法确认是哪份文件。请让用户明确指定要发送的文件路径。')
        }
        path = candidate.path
      }
      if (!path) throw new ToolError('invalid_args', '缺少文件路径。')
      const pathKey = key(path)
      let sent = false
      const message = await sendRequestedFile(path, () => directory, signal, async (name, bytes) => {
        attempted = true
        created.delete(pathKey)
        await sendAttachment(name, bytes)
        sent = true
      }, explicit ? undefined : candidate?.hash)
      if (!sent) throw new ToolError('forbidden', message)
      return { sent: true, message }
    }
  }]
  if (createFile.test(intent)) tools.push({
    name: 'create_weixin_file',
    description: '在当前工作区创建新的 UTF-8 文本文件，不得覆盖。只创建时不要发送，用户明确要求发回时才调用 send_weixin_file。',
    parameters: {
      type: 'object', properties: { path: pathParam, content: { type: 'string', maxLength: 1048576 } },
      required: ['path', 'content'], additionalProperties: false
    },
    effect: 'write',
    handler: async (args, ctx) => {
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
      if (!ctx.untrustedSeen) created.set(key(file.relativePath), { path: file.relativePath, hash: createHash('sha256').update(data).digest('hex') })
      return { path: file.relativePath, created: true }
    }
  })
  return tools
}
