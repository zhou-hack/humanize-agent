import { writeFile } from 'node:fs/promises'
import { ToolError } from '../tools/tool_calling/errors.js'
import { createWorkspace, resolveWorkspaceDestination } from '../tools/tool_calling/file_tools/workspace.js'
import type { ToolDefinition } from '../tools/tool_calling/types.js'
import { sendRequestedFile, type SendAttachment } from './send_file.js'
import type { MediaKind } from './ilink.js'
import type { GrowthService } from '../growth/index.js'
import type { Period } from '../growth/review.js'
import { formatReport } from './weekly.js'

export function createAttachmentTools(
  directory: string, signal: AbortSignal, sendAttachment: SendAttachment, growth?: Pick<GrowthService, 'review'>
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
  const tools: ToolDefinition[] = [{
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
  if (growth) tools.push({
    name: 'send_growth_card',
    description: '从用户当前成长账本生成图卡并发给微信本人。week 为本周成长周报，term 为本学期总结。仅发本次，不会订阅。',
    parameters: {
      type: 'object', properties: { period: { type: 'string', enum: ['week', 'term'] } },
      required: ['period'], additionalProperties: false
    },
    effect: 'send',
    timeoutMs: 85000,
    untrustedResult: true,
    handler: async args => {
      check()
      const report = growth.review((args as { period: Period }).period)
      const summary = formatReport(report)
      const { renderReviewCard } = await import('../growth/card.js')
      const bytes = await renderReviewCard(report)
      await deliver(report.title + '.png', bytes, 'image')
      return { sent: true, summary }
    }
  })
  return tools
}
