import { createAttachmentTools } from './attachment_tools.js'
import type { SendAttachment } from './send_file.js'
import { Agent } from '../agent/index.js'
import type { CliSession } from '../cli/session.js'
import type { LlmClient } from '../llm/types.js'
import type { MemoryService } from '../memory/index.js'
import { renderPrompt } from '../prompt/loader.js'
import { ToolExecutor, ToolRegistry, createWebSearchTools, createWebFetchTools } from '../tools/tool_calling/index.js'

interface Options {
  memory: MemoryService
  llm: LlmClient
  workspaceAccess: CliSession['workspaceAccess']
  contextTokens: () => number | undefined
  getApiKey: () => string | undefined
  getProxy: () => string | undefined
}

export function weixinReply({ memory, llm, workspaceAccess, contextTokens, getApiKey, getProxy }: Options) {
  const { store, growth } = memory
  const commonTools = [
    ...(growth ? [growth.tool()] : []),
    ...createWebSearchTools({ getApiKey, getProxy }),
    ...createWebFetchTools({ getProxy })
  ]
  return async (text: string, previous: string | undefined, signal: AbortSignal, sendAttachment?: SendAttachment) => {
    await memory.initialize()
    signal.throwIfAborted()
    const workspace = workspaceAccess()
    const attachments = sendAttachment ? createAttachmentTools(text, workspace.directory, signal, sendAttachment) : []
    const registry = new ToolRegistry([...commonTools, ...workspace.tools, ...attachments])
    const last = previous ? store.findConversation(previous) : null
    // 网页接手续聊或归档后，微信下一轮使用新对话，避免两个入口同时往同一上下文写入。
    const reuse = last?.source === 'weixin' && last.status === 'active' && last.id !== memory.currentConversationId
    const conversation = reuse ? last : store.createConversation()
    if (!reuse) store.setConversationSource(conversation.id, 'weixin')
    store.setConversationWorkspace(conversation.id, workspace.directory)
    const agent = new Agent({
      llm, contextTokens, registry, agentId: 'weixin',
      executor: new ToolExecutor(registry, { writeLock: workspace.writeLock }),
      system: [
        renderPrompt('init/default-system', { platform: process.platform }),
        workspace.system,
        '你正在微信私聊中回复本人。使用简短纯文本，需要澄清时直接提问。以本轮工作区和工具为准，不能把旧目录的文件当成当前文件。微信固定使用工作区模式，不支持人工审批。命令被拒绝时说明原因，不要请求切换权限。不要把个人信息、文件内容或凭证发送给搜索引擎。本轮有 send_weixin_file 工具时，如果用户明确要求发附件，直接用它发送用户点名的文件；如果用户要求新建文字文件并发回，先用 create_weixin_file 创建，再用 send_weixin_file 发送，无需用户另发命令。只有发送工具成功才可说已发；如果文件不明确，或工具提示不能发送，就说明原因并询问具体路径。'
      ].join('\n'),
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
