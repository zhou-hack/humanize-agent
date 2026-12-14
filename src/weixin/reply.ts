import { createAttachmentTools, type AttachmentCandidate } from './attachment_tools.js'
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
  // 仅保留上一个成功回合中经工具创建、且还没尝试发送的文件。
  let pending: { conversationId: string; directory: string; until: number; files: AttachmentCandidate[] } | undefined
  return async (text: string, previous: string | undefined, signal: AbortSignal, sendAttachment?: SendAttachment) => {
    await memory.initialize()
    signal.throwIfAborted()
    const workspace = workspaceAccess()
    const last = previous ? store.findConversation(previous) : null
    // 网页接手续聊或归档后，微信下一轮使用新对话，避免两个入口同时往同一上下文写入。
    const reuse = last?.source === 'weixin' && last.status === 'active' && last.id !== memory.currentConversationId
    const conversation = reuse ? last : store.createConversation()
    const previousFiles = pending && reuse && pending.conversationId === conversation.id &&
      pending.directory === workspace.directory && pending.until > Date.now() ? pending.files : []
    pending = undefined
    const created = new Map<string, AttachmentCandidate>()
    const attachments = sendAttachment
      ? createAttachmentTools(text, workspace.directory, signal, sendAttachment, previousFiles, created) : []
    const registry = new ToolRegistry([...commonTools, ...workspace.tools, ...attachments])
    if (!reuse) store.setConversationSource(conversation.id, 'weixin')
    store.setConversationWorkspace(conversation.id, workspace.directory)
    const agent = new Agent({
      llm, contextTokens, registry, agentId: 'weixin',
      executor: new ToolExecutor(registry, { writeLock: workspace.writeLock }),
      system: [
        renderPrompt('init/default-system', { platform: process.platform }),
        workspace.system,
        '你正在微信私聊中回复本人。使用简短纯文本，需要澄清时直接提问。以本轮工作区和工具为准，不能把旧目录的文件当成当前文件。微信固定使用工作区模式，不支持人工审批。命令被拒绝时说明原因，不要请求切换权限。不要把个人信息、文件内容或凭证发送给搜索引擎。微信里的「你试试能不能发给我」或「把刚才那份发我」是接着上文索要附件，不是问本机路径。用户点名文件时把相对路径传给 send_weixin_file；如果指刚创建的那份，调用 send_weixin_file 时省略 path，服务端会检查是否有唯一候选。新建文字文件优先用 create_weixin_file，即使用户暂时没说要发；明确要求发送才调用发送工具。工具确认成功后才说已发；不确定是哪份就问，不要猜。'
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
    const result = await agent.run({ text, signal })
    if (created.size && !signal.aborted) pending = {
      conversationId: conversation.id, directory: workspace.directory,
      until: Date.now() + 30 * 60 * 1000, files: [...created.values()]
    }
    return result
  }
}
