import { Agent } from '../agent/index.js'
import type { LlmClient } from '../llm/types.js'
import type { MemoryService } from '../memory/index.js'
import { renderPrompt } from '../prompt/loader.js'
import { ToolExecutor, ToolRegistry, createWebSearchTools, createWebFetchTools } from '../tools/tool_calling/index.js'

interface Options {
  memory: MemoryService
  llm: LlmClient
  contextTokens: () => number | undefined
  getApiKey: () => string | undefined
  getProxy: () => string | undefined
}

/** 微信只使用成长查询和网页工具，不注册电脑工作区、命令或审批工具。 */
export function weixinReply({ memory, llm, contextTokens, getApiKey, getProxy }: Options) {
  const { store, growth } = memory
  const registry = new ToolRegistry([
    ...(growth ? [growth.tool()] : []),
    ...createWebSearchTools({ getApiKey, getProxy }),
    ...createWebFetchTools({ getProxy })
  ])
  return async (text: string, previous: string | undefined, signal: AbortSignal) => {
    await memory.initialize()
    signal.throwIfAborted()
    const last = previous ? store.findConversation(previous) : null
    // 网页接手续聊或归档后，微信下一轮使用新对话，避免两个入口同时往同一上下文写入。
    const reuse = last?.source === 'weixin' && last.status === 'active' && last.id !== memory.currentConversationId
    const conversation = reuse ? last : store.createConversation()
    if (!reuse) store.setConversationSource(conversation.id, 'weixin')
    const agent = new Agent({
      llm, contextTokens, registry, executor: new ToolExecutor(registry),
      system: renderPrompt('init/default-system', { platform: process.platform }) +
        '\n你正在微信私聊中回复本人。使用简短纯文本，需要澄清时直接提问。可查询成长档案和网页，无法操作本机。不要把个人身份信息和成长档案发送给搜索引擎。',
      memory: {
        store, growth,
        initialize: () => memory.initialize(),
        startConversation: async () => conversation,
        getInitializationContext: id => memory.getInitializationContext(id),
        recordMessage: async input => {
          const message = store.appendMessage({ ...input, conversationId: conversation.id })
          memory.summaries.notifyMessage(conversation.id)
          return { conversation, message }
        }
      }
    })
    return agent.run({ text, signal })
  }
}
