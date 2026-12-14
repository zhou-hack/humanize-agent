import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { basename } from 'node:path'
import type { LlmImageBlock } from '../llm/types.js'
import { createWorkspace, resolveWorkspaceDestination, resolveWorkspaceDirectory } from '../tools/tool_calling/file_tools/workspace.js'
import type { ILinkClient, MessageItem } from './ilink.js'
import { transcribe } from './voice.js'

const labels = ['', '', '图片', '语音', '文件', '视频']

function imageType(data: Buffer): LlmImageBlock['mediaType'] | undefined {
  if (data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) return 'image/png'
  if (data[0] === 255 && data[1] === 216 && data[2] === 255) return 'image/jpeg'
  if (data.toString('ascii', 0, 4) === 'GIF8') return 'image/gif'
  if (data.toString('ascii', 0, 4) === 'RIFF' && data.toString('ascii', 8, 12) === 'WEBP') return 'image/webp'
}

function filename(item: MessageItem, mime?: string) {
  if (item.type === 2) return 'image.' + (mime?.split('/')[1] ?? 'bin')
  if (item.type === 3) return item.voice_item?.encode_type === 7 ? 'voice.mp3' : 'voice.silk'
  if (item.type === 5) return 'video.mp4'
  const name = basename((item.file_item?.file_name ?? '').replaceAll('\\', '/'))
    .replace(/[<>:"|?*\p{C}]/gu, '_').slice(-100).replace(/[. ]+$/u, '')
  if (/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(name)) return '_' + name
  return name || 'file.bin'
}

async function save(directory: string, name: string, data: Buffer, signal: AbortSignal) {
  const workspace = await createWorkspace(directory)
  for (const path of ['inbox', 'inbox/weixin']) {
    const target = await resolveWorkspaceDestination(workspace, path)
    try {
      await mkdir(target.absolutePath, { mode: 0o700 })
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
    await resolveWorkspaceDirectory(workspace, path)
  }
  const folder = await resolveWorkspaceDestination(workspace, 'inbox/weixin/' + randomUUID())
  await mkdir(folder.absolutePath, { mode: 0o700 })
  const file = await resolveWorkspaceDestination(workspace, folder.relativePath + '/' + name)
  await writeFile(file.absolutePath, data, { flag: 'wx', mode: 0o600, signal })
  return file.relativePath
}

export async function receiveMedia(items: MessageItem[], client: ILinkClient, directory: string | undefined, signal: AbortSignal) {
  const notes: string[] = []
  const images: LlmImageBlock[] = []
  let remaining = 20 * 1024 * 1024
  let visionBudget = 4 * 1024 * 1024
  for (const item of items.slice(0, 8)) {
    signal.throwIfAborted()
    const voice = item.type === 3 ? item.voice_item : undefined
    let transcript = voice?.text?.trim()
    let path: string | undefined
    try {
      if (!directory || !remaining) throw new Error('无可用工作区或超过接收上限')
      const data = await client.download(item, signal, remaining)
      remaining -= data.length
      const mime = item.type === 2 ? imageType(data) : undefined
      path = await save(directory, filename(item, mime), data, signal)
      notes.push('[' + labels[item.type] + '] ' + path)
      if (mime && data.length <= visionBudget) {
        images.push({ type: 'image', mediaType: mime, data: data.toString('base64') })
        visionBudget -= data.length
      }
      if (voice && !transcript) transcript = await transcribe(data, signal)
    } catch {
      signal.throwIfAborted()
      if (!path && !transcript) notes.push('[' + labels[item.type] + '接收失败，请告知用户重新发送或检查大小]')
    }
    if (transcript) notes.push('[语音转写] ' + transcript)
    else if (voice && path) notes.push('[语音未能转写，请用户用文字补充]')
  }
  if (items.length > 8) notes.push('[超出单条消息 8 个附件的上限，其余未接收]')
  return { notes, images }
}
