import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import type { AgentEvent } from '../agent/index.js'
import { assertNonSensitivePath } from '../tools/tool_calling/command_tools/readonly_paths.js'

export class EditedFiles {
  private calls = new Set<string>()
  private paths = new Set<string>()

  observe(event: AgentEvent): void {
    if (event.type === 'tool_call') this.called(event.agentId, event.call.id, event.call.name)
    if (event.type === 'tool_result') this.finished(event.agentId, event.toolUseId, event.result)
  }

  called(agent: string | undefined, id: string, name: string): void {
    const key = JSON.stringify([agent, id])
    this.calls.delete(key)
    if (name === 'edit_file') this.calls.add(key)
  }

  finished(agent: string | undefined, id: string, result: unknown): string | undefined {
    if (!this.calls.delete(JSON.stringify([agent, id]))) return
    const edit = result as { ok?: unknown; data?: { changed?: unknown; path?: unknown } } | null
    if (edit?.ok !== true || edit.data?.changed !== true || typeof edit.data.path !== 'string') return
    this.paths.add(edit.data.path)
    return edit.data.path
  }

  async names(workspace: string): Promise<string[]> {
    const names = new Set<string>()
    for (const file of this.paths) {
      try {
        const checked = await shareableFile(workspace, file)
        if (!checked) continue
        const { full } = checked
        const name = path.basename(full)
        if (name.length <= 255) names.add(name)
        if (names.size === 100) break
      } catch {
        // 文件被删除、不可读或受限时，仍然同步正文。
      }
    }
    return [...names]
  }
}

export async function shareableFile(workspace: string, file: string) {
  if (path.isAbsolute(file) || /[:\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(file)) return
  if (file.split(/[\\/]/u).some(part => !part || part.startsWith('.') || part.trim() !== part)) return
  assertNonSensitivePath(file)
  if (/^(src[\\/]data[\\/])|(?:^|[\\/])(?:llm-settings\.json|node_modules)(?:[\\/]|$)/iu.test(file)) return
  const root = await realpath(workspace)
  const full = path.resolve(root, file)
  const stat = await lstat(full)
  if (await realpath(full) !== full || !stat.isFile() || stat.nlink !== 1) return
  return { full, stat }
}
