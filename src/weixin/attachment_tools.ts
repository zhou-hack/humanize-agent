import { createHash } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { ToolError } from '../tools/tool_calling/errors.js'
import { createWorkspace, resolveWorkspaceDestination } from '../tools/tool_calling/file_tools/workspace.js'
import type { ToolDefinition } from '../tools/tool_calling/types.js'
import { sendRequestedFile, type SendAttachment } from './send_file.js'

export interface AttachmentCandidate { path: string; hash: string }

const createFile = /(?:建|生成|写|制作|保存)(?!好?的|了|过)[^。！？\r\n]{0,40}(?:文件|文档|文本|[\w一-龥]\.\w+)|\b(?:create|make|write)\b[^?!\r\n]{0,60}\bfile\b/iu
const negative = /(?:不要|不用|不需要|不必|别发|别传|禁止|无需|暂不|先不|取消|不许|不准|(?<!能)不能|不想|不希望)|\b(?:don't|do not|never)\b/iu
const discussion = /(?:示例|举例|例如|比如|解释|引用|假如|如果|转述|翻译|怎么发|如何发|发送功能|发送工具|网页说|工具输出)|\b(?:example|quote|explain)\b/iu
const clarify = '无法确认是哪份文件，只问用户想发哪个文件。'

function key(path: string): string {
  const value = path.replaceAll('\\', '/').split('/').filter(part => part !== '.').join('/')
  return process.platform === 'win32' ? value.toLowerCase() : value
}

// 只从本轮原话取发送动作及其宾语。省略或指代只允许匹配实际创建记录，不能用模型给的路径补全。
function targetOf(text: string, creating: boolean): string | undefined {
  const request = (creating ? text.split(/[，,。；;\n]|然后|并且|并/u).at(-1)! : text)
    .trim().replace(/[。！？!?~～\s]+$/u, '')
    .replace(/^(?:(?:麻烦|请|帮我|你|试试|试一下|看看|能不能|可不可以|可以|能否|能|再|现在|直接|给我|把|将|用附件|作为附件|以附件形式|please)\s*)+/iu, '')
    .replace(/(?:可以吗|行吗|好吗|看看|试试|一下|一份|吧|吗|呀|啊|呢|啦)+$/u, '').trim()
  const action = /(?:发(?:送)?|传)(?:回(?:来)?|过来|来)?(?:给我|我)?(?:一下|一份)?|\b(?:send|attach)\b/iu
  const match = action.exec(request)
  if (!match) return
  const before = request.slice(0, match.index).trim().replace(/给我$/u, '')
  const after = request.slice(match.index + match[0].length).replace(/(?:给我|\s+(?:to me|back))$/iu, '').trim()
  if (before && after) return
  const target = before || after
  if (/^(?:(?:刚才|刚刚|之前|上轮|上一个|刚)(?:建好|创建|生成|写好|建|写)?的?)?(?:这|那|它|上面|这个|那个)?(?:个|份)?(?:文件|文档|附件|文本文件)?(?:作为附件|以附件形式)?$/u.test(target)
    || /^(?:it|that file|the file|me|back)$/iu.test(target)) return ''
  // 整个宾语须为单一路径，不从并列文件或说明文字中挑一个。
  if (/[\r\n，,、；;。！？!?]|(?:\.\w+)(?:\s|和|或|与|及|以及)/u.test(target)) return
  return /\.[\p{L}\d_-]+$/u.test(target) || /^[a-z\d_-]+$/iu.test(target) ? target : undefined
}

export function createAttachmentTools(
  text: string, directory: string, signal: AbortSignal, sendAttachment: SendAttachment,
  previous: readonly AttachmentCandidate[] = [], created = new Map<string, AttachmentCandidate>()
): ToolDefinition[] {
  const intent = text.replace(/「[^」]*」|『[^』]*』|“[^”]*”|‘[^’]*’|"[^"]*"|'[^']*'|`[^`]*`|^\s*>.*$/gmu, value => {
    // 允许给路径加引号，但引号中的指令不能提供发送动作。
    const literal = value.slice(1, -1)
    return !value.trimStart().startsWith('>') && /^[^\s，。！？,;；]+\.\w+$/u.test(literal) && !/[发传]|\b(?:send|attach)\b/iu.test(literal)
      ? literal : '【引用】'
  })
  const creating = createFile.test(intent)
  const target = negative.test(intent) || discussion.test(intent) ? undefined : targetOf(intent, creating)
  let attempted = false
  const pathParam = { type: 'string', minLength: 1, maxLength: 4096 }
  const tools: ToolDefinition[] = [{
    name: 'send_weixin_file',
    description: '仅在本轮本人请求发文件时，作为微信附件发回。点名时传工作区相对路径，省略时可不传 path，服务端核对唯一文件。多个候选只问要哪个文件。成功后不要重复发送。',
    parameters: { type: 'object', properties: { path: pathParam }, additionalProperties: false },
    effect: 'send',
    timeoutMs: 85000,
    handler: async (args, ctx) => {
      const { path } = args as { path?: string }
      signal.throwIfAborted()
      if (target === undefined || target.includes('【引用】')) {
        throw new ToolError('forbidden', '本轮没有明确要求发送附件，不会发送。')
      }
      if (attempted) throw new ToolError('conflict', '本轮已尝试发送附件，请勿重复发送。')
      const candidates = creating ? [...created.values()] : previous
      const candidate = candidates.length === 1 ? candidates[0] : undefined
      const implicit = creating || !target
      const selected = implicit ? candidate?.path : target
      if (!selected || (!implicit && !path) || (path && key(path) !== key(selected)) || (target && key(target) !== key(selected))
        || (implicit && ctx.untrustedSeen)) {
        throw new ToolError('forbidden', clarify)
      }
      let sent = false
      const message = await sendRequestedFile(selected, () => directory, signal, async (name, bytes) => {
        if (attempted) throw new ToolError('conflict', '本轮已尝试发送附件。')
        attempted = true
        created.clear()
        await sendAttachment(name, bytes)
        sent = true
      }, implicit ? candidate?.hash : undefined)
      if (!sent) throw new ToolError('forbidden', message)
      return { sent: true, message }
    }
  }]
  if (creating) tools.push({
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
      if (!attempted && !ctx.untrustedSeen) created.set(key(file.relativePath), { path: file.relativePath, hash: createHash('sha256').update(data).digest('hex') })
      return { path: file.relativePath, created: true }
    }
  })
  return tools
}
