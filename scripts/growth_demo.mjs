import { writeFile } from 'node:fs/promises'
import { createOpenAIClient } from '../dist/llm/index.js'
import { sample, terms } from '../src/ui/src/growthSample.js'

const question = '接下来两周，我该做什么来推进自己的发展？'
const client = createOpenAIClient({ apiMode: 'chat_completions' })
const answers = []
for (let count = 0; count <= sample.length; count++) {
  const records = sample.slice(0, count).map(({ date, evidence }) => ({ date, evidence }))
  const result = await client.complete({
    system: '你是大学生成长教练，直接用第二人称给出一条具体建议。结合最近经历，安排两周行动和明确的验收成果。只采用输入的经历，不编造技能或目标，不假定原型已经上线，不要求凑数或虚构指标。没有资料时提供通用探索办法。仅输出一段自然中文，限 90 字，不用标题、Markdown 或寒暄。',
    messages: [{ role: 'user', content: JSON.stringify({ question, records }) }],
    signal: AbortSignal.timeout(90000)
  })
  const answer = result.content.flatMap(b => b.type === 'text' ? [b.text] : []).join('').trim()
  if (!answer || answer.length > 500) throw new Error('回答缺失或过长，请检查模型')
  answers.push(answer)
  console.log(terms[count - 1] ?? '空档案', answer)
}
const output = { question, model: process.env.OPENAI_MODEL, baseline: answers.shift(), answers }
await writeFile(new URL('../src/ui/src/growthAnswers.json', import.meta.url), JSON.stringify(output, null, 2) + '\n')
