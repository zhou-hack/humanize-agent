// 输入框里的「引用」：历史对话、预留的工具模块。
// 发给 Agent 的是普通文本（每个引用一行指令 + 用户输入），聊天里再把这些行还原成小卡片；
// 历史对话从库里读出来的用户消息同样适用，因此不需要额外存储格式。

const CONVERSATION_LINE = /^请先用 get_conversation 读取历史对话「(.*)」（id: ([\w-]+)）。$/
const TOOL_LINE = /^请优先使用 (\w+) 工具。$/

export function refLine(ref) {
  if (ref.kind === 'conversation') {
    const title = (ref.title || '未命名对话').replace(/[\r\n「」]/g, ' ').trim()
    return `请先用 get_conversation 读取历史对话「${title}」（id: ${ref.id}）。`
  }
  return `请优先使用 ${ref.tool} 工具。`
}

export function composeRefText(refs, text) {
  const body = text.trim()
  if (!refs.length) return body
  return `${refs.map(refLine).join('\n')}\n\n${body}`
}

/** 拆出开头连续的引用行；没有引用时原样返回。 */
export function parseRefs(text) {
  const lines = String(text ?? '').split('\n')
  const refs = []
  let index = 0
  for (; index < lines.length; index++) {
    const line = lines[index].trim()
    const conversation = CONVERSATION_LINE.exec(line)
    if (conversation) {
      refs.push({ kind: 'conversation', title: conversation[1], id: conversation[2] })
      continue
    }
    const tool = TOOL_LINE.exec(line)
    if (tool) {
      refs.push({ kind: 'tool', tool: tool[1] })
      continue
    }
    break
  }
  if (!refs.length) return { refs: [], body: text }
  return { refs, body: lines.slice(index).join('\n').trim() }
}
