const LIMIT = 90

/** 把工具参数压成一行可读摘要：run_command 显示命令，文件类显示路径，移动显示 源 → 目标。 */
export function argSummary(args) {
  if (!args || typeof args !== 'object') return ''
  const text = (value) => (typeof value === 'string' ? value : '')
  let line = text(args.command) || text(args.query) || text(args.url)
  if (!line && args.source) line = `${text(args.source)} → ${text(args.destination)}`
  if (!line && args.role) line = `${text(args.role)} · ${text(args.model)}`
  if (!line) line = text(args.path) || text(args.pattern) || text(args.name) || text(args.id)
  if (!line) line = Object.values(args).find((value) => typeof value === 'string') ?? ''
  line = line.replace(/\s+/g, ' ').trim()
  return line.length > LIMIT ? `${line.slice(0, LIMIT)}…` : line
}

const TOOL_LABELS = {
  run_command: '执行命令',
  read_file: '读取文件',
  edit_file: '编辑文件',
  list_directory: '查看目录',
  get_workspace_directory: '当前目录',
  stat_path: '查看路径信息',
  find_path: '查找路径',
  search_text: '搜索文本',
  create_directory: '新建目录',
  move_path: '移动路径',
  delete_path: '删除路径',
  web_search: '网页搜索',
  web_fetch: '读取网页',
  read_skill: '读取技能',
  query_growth: '查询成长档案',
  offer_life_save: '人生存档',
  ask_user: '询问用户',
  remember: '写入记忆',
  forget_memory: '删除记忆',
  list_memory: '查看记忆',
  search_memory: '搜索记忆',
  get_conversation: '读取对话',
  save_sticker: '保存表情包',
  search_stickers: '搜索表情包',
  send_sticker: '发送表情包',
  delegate_task: '派活',
  wait_for: '等待成员',
  send_message: '发消息给成员',
  cancel_agent: '终止成员',
  report: '交付',
  ask_lead: '求助主管'
}

/** 工具的中文名；MCP 工具显示为“MCP · 工具名”，未识别的保留原名。 */
export function toolLabel(name) {
  if (!name) return ''
  if (TOOL_LABELS[name]) return TOOL_LABELS[name]
  const mcp = /^mcp__[^_]+(?:_[^_]+)*?__(.+)$/.exec(name)
  return mcp ? `MCP · ${mcp[1]}` : name
}
