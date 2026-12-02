const LIMIT = 90

/** 把工具参数压成一行可读摘要：run_command 显示命令，文件类显示路径，移动显示 源 → 目标。 */
export function argSummary(args) {
  if (!args || typeof args !== 'object') return ''
  const text = (value) => (typeof value === 'string' ? value : '')
  let line = text(args.command) || text(args.query) || text(args.url)
  if (!line && args.source) line = `${text(args.source)} → ${text(args.destination)}`
  if (!line) line = text(args.path) || text(args.pattern) || text(args.name) || text(args.id)
  if (!line) line = Object.values(args).find((value) => typeof value === 'string') ?? ''
  line = line.replace(/\s+/g, ' ').trim()
  return line.length > LIMIT ? `${line.slice(0, LIMIT)}…` : line
}
