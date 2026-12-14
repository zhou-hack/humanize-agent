import { writeFile } from 'node:fs/promises'
import { ToolError } from '../tools/tool_calling/errors.js'
import { createWorkspace, resolveWorkspaceDestination } from '../tools/tool_calling/file_tools/workspace.js'
import type { ToolDefinition } from '../tools/tool_calling/types.js'
import { sendRequestedFile, type SendAttachment } from './send_file.js'

export function createAttachmentTools(
  directory: string, signal: AbortSignal, sendAttachment: SendAttachment
): ToolDefinition[] {
  let attempted = false
  const pathParam = { type: 'string', minLength: 1, maxLength: 4096 }
  return [{
    name: 'send_weixin_file',
    description: '把当前工作区的普通文件作为微信附件发回绑定本人。根据私聊上下文确定文件并传入工作区相对路径。成功后不要重复发送。',
    parameters: { type: 'object', properties: { path: pathParam }, required: ['path'], additionalProperties: false },
    effect: 'send',
    timeoutMs: 85000,
    handler: async (args) => {
      const { path } = args as { path: string }
      signal.throwIfAborted()
      if (attempted) throw new ToolError('conflict', '本轮已尝试发送附件，请勿重复发送。')
      let sent = false
      const message = await sendRequestedFile(path, () => directory, signal, async (name, bytes) => {
        if (attempted) throw new ToolError('conflict', '本轮已尝试发送附件。')
        attempted = true
        await sendAttachment(name, bytes)
        sent = true
      })
      if (!sent) throw new ToolError('forbidden', message)
      return { sent: true, message }
    }
  }, {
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
