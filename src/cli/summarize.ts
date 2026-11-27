import type { LlmClient } from '../llm/types.js'
import type { ConversationSummarizer } from '../memory/summarize.js'
import { renderPrompt } from '../prompt/loader.js'

export function createLlmSummarizer(llm: LlmClient): ConversationSummarizer {
  return async ({ title, desc, messages }) => {
    const response = await llm.complete({
      system: renderPrompt('task/summarize'),
      messages: [{
        role: 'user',
        content: JSON.stringify({ title, desc, messages })
      }]
    })
    const text = response.content
      .flatMap((block) => block.type === 'text' ? [block.text] : [])
      .join('\n')
      .trim()
    // 模型可能在 JSON 外包一层 ``` 围栏、说明文字或思考标签，先清掉再解析
    const parsed = parseSummary(text)

    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      throw new Error('会话总结必须是 JSON 对象')
    }
    const record = parsed as Record<string, unknown>
    if (typeof record.title !== 'string' || typeof record.desc !== 'string') {
      throw new Error('会话总结必须包含字符串 title 和 desc')
    }

    const nextTitle = record.title.trim()
    const nextDesc = record.desc.trim()
    if (!nextTitle || !nextDesc) {
      throw new Error('会话总结必须包含非空 title 和 desc')
    }
    return { title: nextTitle, desc: nextDesc }
  }
}

function parseSummary(text: string): unknown {
  const candidates: string[] = []
  const cleaned = text
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .replace(/```(?:json)?/gi, '')
    .trim()
  const first = cleaned.indexOf('{')
  const last = cleaned.lastIndexOf('}')
  if (first !== -1 && last > first) candidates.push(cleaned.slice(first, last + 1))
  candidates.push(cleaned)

  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate)
    } catch {
      // 尝试下一种写法
    }
  }
  throw new Error('会话总结不是有效的 JSON')
}
