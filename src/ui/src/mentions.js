// 输入框里键入 @ 可选择的模块。目前只是「提示 Agent 优先使用某个工具」的预留入口，
// 以后接入更多模块（如技能、MCP 服务、文件）时在这里追加即可。
export const MENTION_MODULES = [
  { tool: 'web_search', label: '网页搜索', desc: '联网搜索最新信息' },
  { tool: 'search_memory', label: '搜索记忆', desc: '在长期记忆中检索' }
]

/** 光标前形如 `@关键字` 的片段；没有时返回 null。@ 必须在行首或空白之后。 */
export function findMention(text, cursor) {
  const before = text.slice(0, cursor)
  const match = /(^|\s)@([^\s@]*)$/.exec(before)
  if (!match) return null
  return { start: before.length - match[2].length - 1, query: match[2] }
}

/**
 * 技能与 MCP 是预留入口：传入 skills=[{ name, desc }]、mcpServers=[{ id, name?, desc? }] 即可出现在菜单里，
 * 选中后分别提示 Agent 读取该技能 / 优先使用该 MCP 服务的工具。目前后端还没有把清单提供给界面，默认为空。
 */
export function mentionItems(query, conversations, { skills = [], mcpServers = [] } = {}, limit = 8) {
  const q = query.trim().toLowerCase()
  const modules = MENTION_MODULES
    .filter((m) => !q || m.label.toLowerCase().includes(q) || m.tool.includes(q))
    .map((m) => ({ key: `tool:${m.tool}`, section: '模块', kind: 'tool', tool: m.tool, label: m.label, desc: m.desc }))
  const skillItems = skills
    .filter((s) => !q || s.name.toLowerCase().includes(q) || (s.desc || '').toLowerCase().includes(q))
    .map((s) => ({ key: `skill:${s.name}`, section: '技能', kind: 'skill', name: s.name, label: s.name, desc: s.desc || '' }))
  const mcpItems = mcpServers
    .filter((m) => !q || (m.name || m.id).toLowerCase().includes(q) || m.id.toLowerCase().includes(q))
    .map((m) => ({ key: `mcp:${m.id}`, section: 'MCP', kind: 'mcp', id: m.id, label: m.name || m.id, desc: m.desc || '' }))
  const history = conversations
    .filter((c) => !q || (c.title || '未命名对话').toLowerCase().includes(q))
    .slice(0, limit)
    .map((c) => ({
      key: `conversation:${c.id}`, section: '历史对话', kind: 'conversation',
      id: c.id, title: c.title || '未命名对话', label: c.title || '未命名对话', desc: ''
    }))
  return [...modules, ...skillItems, ...mcpItems, ...history]
}
