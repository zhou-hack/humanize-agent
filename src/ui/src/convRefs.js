// 输入框里的「引用」：历史对话、技能、MCP 服务、预留的工具模块。
// 发给 Agent 的是普通文本（每个引用一行指令 + 用户输入），聊天里再把这些行还原成小卡片；
// 历史对话从库里读出来的用户消息同样适用，因此不需要额外存储格式。

const CONVERSATION_LINE = /^请先用 get_conversation 读取历史对话「(.*)」（id: ([\w-]+)）。$/
const SKILL_LINE = /^请先用 read_skill 读取技能「(.*)」。$/
const MCP_LINE = /^请优先使用 MCP 服务「(.*)」提供的工具。$/
const TOOL_LINE = /^请优先使用 (\w+) 工具。$/

const clean = (text) => String(text ?? '').replace(/[\r\n「」]/g, ' ').trim()

export function refLine(ref) {
  if (ref.kind === 'conversation') {
    return `请先用 get_conversation 读取历史对话「${clean(ref.title) || '未命名对话'}」（id: ${ref.id}）。`
  }
  if (ref.kind === 'skill') return `请先用 read_skill 读取技能「${clean(ref.name)}」。`
  if (ref.kind === 'mcp') return `请优先使用 MCP 服务「${clean(ref.id)}」提供的工具。`
  return `请优先使用 ${ref.tool} 工具。`
}

export function composeRefText(refs, text) {
  const body = text.trim()
  if (!refs.length) return body
  return `${refs.map(refLine).join('\n')}\n\n${body}`
}

function parseLine(line) {
  const conversation = CONVERSATION_LINE.exec(line)
  if (conversation) return { kind: 'conversation', title: conversation[1], id: conversation[2] }
  const skill = SKILL_LINE.exec(line)
  if (skill) return { kind: 'skill', name: skill[1] }
  const mcp = MCP_LINE.exec(line)
  if (mcp) return { kind: 'mcp', id: mcp[1] }
  const tool = TOOL_LINE.exec(line)
  if (tool) return { kind: 'tool', tool: tool[1] }
  return null
}

/** 拆出开头连续的引用行；没有引用时原样返回。 */
export function parseRefs(text) {
  const lines = String(text ?? '').split('\n')
  const refs = []
  let index = 0
  for (; index < lines.length; index++) {
    const ref = parseLine(lines[index].trim())
    if (!ref) break
    refs.push(ref)
  }
  if (!refs.length) return { refs: [], body: text }
  return { refs, body: lines.slice(index).join('\n').trim() }
}
