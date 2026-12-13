import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Agent } from '../dist/agent/index.js'
import { createOpenAIClient } from '../dist/llm/index.js'
import { CoreMemory, MemoryService, MemoryStore } from '../dist/memory/index.js'
import { renderPrompt } from '../dist/prompt/loader.js'
import { ToolExecutor, ToolRegistry } from '../dist/tools/tool_calling/index.js'

const question = '我最初想做什么？后来做过什么项目？请查询成长账本，根据两段经历推荐一个方向，引用原话。没有记录就直说，不要猜。'
const facts = [
  '2024年9月1日我刚上大一，立志将来做人工智能应用开发。',
  '2025年10月3日我用 Vue 独立完成两个前端项目，目标是找前端实习。'
]

async function check(dir) {
  const llm = createOpenAIClient({ apiMode: 'chat_completions' })
  const memory = new MemoryService({
    store: new MemoryStore({ path: ':memory:' }),
    core: new CoreMemory({ path: join(dir, 'MEMORY.md') }),
    growthLlm: llm,
    summarize: async () => ({ title: '验收', desc: '模拟对话' })
  })
  try {
    const registry = new ToolRegistry([memory.growth.tool()])
    const agent = new Agent({
      llm, memory, registry, executor: new ToolExecutor(registry),
      contextTokens: () => Number(process.env.GROWTH_CONTEXT_TOKENS || 1000000),
      system: renderPrompt('init/default-system', { platform: process.platform })
    })
    const sources = new Set()
    async function run(text) {
      const { id } = await memory.startNewConversation()
      const result = await agent.run({
        text,
        onEvent(event) {
          if (event.type === 'tool_result' && event.result.ok) {
            for (const row of event.result.data.events ?? []) sources.add(row.conversation_id)
          }
        }
      })
      await memory.growth.flush()
      if (memory.growth.store.query().failed) throw new Error('抽取失败')
      return { id, text: result.text }
    }
    console.log('空账本回答', (await run(question)).text)
    if (memory.growth.store.query().events.length) throw new Error('将提问误记为经历')
    const ids = []
    for (const [index, fact] of facts.entries()) {
      const { id } = await run(fact + ' 请只回复收到。')
      ids.push(id)
      const rows = memory.growth.store.query().events.filter(row => row.conversation_id === id)
      if (!rows.length) throw new Error('未提取成长经历')
      console.log('提取记录', rows.map(row => [row.date, row.content, row.evidence]))
      const expectedDate = ['2024-09-01', '2025-10-03'][index]
      if (rows.some(row => row.date !== expectedDate)) throw new Error('历史事件或目标的日期错误')
    }
    const ledger = memory.growth.store
    if (!ledger.query({ skill: 'Vue', from: '2025-10-03', to: '2025-10-03' }).events.length ||
        !ledger.query().events.some(row => row.goal)) throw new Error('技能、日期或目标未正确提取')
    sources.clear()
    const answer = await run(question)
    console.log('有记录回答', answer.text)
    if (!ids.every(id => sources.has(id))) throw new Error('未通过工具读到两个来源会话')
    if (!/Vue/i.test(answer.text) || !/人工智能|AI/i.test(answer.text)) throw new Error('回答未覆盖两段经历')
    console.log('通过：跨会话查询命中两段经历。请对照原话核实建议。')
  } finally {
    await memory.close()
  }
}

const dir = await mkdtemp(join(tmpdir(), 'growth-check-'))
try {
  await check(dir)
} catch (error) {
  const reason = error.code ? [error.name, error.code, error.status].filter(Boolean).join(' ') : error.message
  console.error('验收未通过', reason)
  process.exitCode = 1
} finally {
  await rm(dir, { recursive: true, force: true })
}
