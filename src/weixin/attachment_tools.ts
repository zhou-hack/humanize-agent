import { writeFile } from 'node:fs/promises'
import { ToolError } from '../tools/tool_calling/errors.js'
import { createWorkspace, resolveWorkspaceDestination } from '../tools/tool_calling/file_tools/workspace.js'
import type { ToolDefinition } from '../tools/tool_calling/types.js'
import { sendRequestedFile, type SendAttachment } from './send_file.js'
import type { MediaKind } from './ilink.js'
import { speak } from './voice.js'

export function createAttachmentTools(
  directory: string, signal: AbortSignal, sendAttachment: SendAttachment
): ToolDefinition[] {
  let attempted = false
  const check = () => {
    signal.throwIfAborted()
    if (attempted) throw new ToolError('conflict', '本轮已尝试发送附件，请勿重复发送。')
  }
  const deliver: SendAttachment = async (name, bytes, kind) => {
    check()
    attempted = true
    if (kind) await sendAttachment(name, bytes, kind)
    else await sendAttachment(name, bytes)
  }
  const pathParam = { type: 'string', minLength: 1, maxLength: 4096 }
  return [{
    name: 'send_weixin_file',
    description: '将工作区文件发给微信本人，传相对路径。默认按扩展名识别图片、视频、SILK/WAV 语音，其余发文件。用户要原文件时指定 kind=file。',
    parameters: {
      type: 'object', properties: { path: pathParam, kind: { enum: ['image', 'video', 'voice', 'file'] } },
      required: ['path'], additionalProperties: false
    },
    effect: 'send',
    timeoutMs: 85000,
    handler: async (args) => {
      const { path, kind } = args as { path: string; kind?: MediaKind }
      check()
      let sent = false
      const message = await sendRequestedFile(path, () => directory, signal, async (name, bytes) => {
        const format = kind ?? (/\.(?:png|jpe?g|gif|webp)$/i.test(name) ? 'image'
          : /\.(?:mp4|mov|m4v)$/i.test(name) ? 'video' : /\.(?:silk|wav)$/i.test(name) ? 'voice' : undefined)
        await deliver(name, bytes, format)
        sent = true
      })
      if (!sent) throw new ToolError('forbidden', message)
      return { sent: true, message }
    }
  }, ...(process.platform === 'win32' ? [{
    name: 'send_weixin_voice',
    description: '用本机语音合成将短文字作为微信语音消息发送给本人，限一分钟内。与附件共用每轮一次的发送额度。',
    parameters: { type: 'object', properties: { text: { type: 'string', minLength: 1, maxLength: 220 } }, required: ['text'], additionalProperties: false },
    effect: 'send',
    timeoutMs: 85000,
    handler: async (args) => {
      check()
      const bytes = await speak((args as { text: string }).text, signal)
      await deliver('voice.silk', bytes, 'voice')
      return { sent: true }
    }
  } satisfies ToolDefinition] : []), {
    name: 'create_weixin_file',
    description: '在当前工作区创建新的 UTF-8 文本文件，不得覆盖。返回可供 send_weixin_file 使用的相对路径。',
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
      return { path: file.relativePath, created: true }
    }
  }]
}
