import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import { loadEnvFile } from 'node:process'
import {
  Anthropic,
  AnthropicError,
  APIConnectionError,
  APIConnectionTimeoutError,
  APIError,
  APIUserAbortError
} from '@anthropic-ai/sdk'
import type {
  ContentBlockParam,
  Message,
  MessageCreateParamsNonStreaming,
  MessageParam,
  Tool
} from '@anthropic-ai/sdk/resources/messages'
import type { LlmClient, LlmOutputBlock, LlmRequest, LlmResponse } from '../types.js'
import { describeUpstream } from '../upstream.js'

const DEFAULT_MAX_TOKENS = 4096
const ANTHROPIC_UNLIMITED_MAX_TOKENS = 64_000
// SDK 会在发出前拒绝预计耗时超过 10 分钟的非流式请求（约 max_tokens > 21333），超过此值的非流式调用改走流式
const NON_STREAMING_MAX_TOKENS = 16_000

export interface AnthropicClientOptions {
  apiKey?: string
  baseURL?: string
  model?: string
  /** null 表示不限制；Anthropic 接口必须带上限，此时使用较大的固定值。 */
  maxTokens?: number | null
  envPath?: string | false
  client?: Anthropic
}

export type AnthropicClientErrorCode =
  | 'config'
  | 'authentication'
  | 'permission'
  | 'not_found'
  | 'invalid_request'
  | 'rate_limit'
  | 'timeout'
  | 'aborted'
  | 'network'
  | 'api'

export class AnthropicClientError extends Error {
  constructor(
    readonly code: AnthropicClientErrorCode,
    message: string,
    readonly retryable: boolean,
    readonly status?: number,
    /** 上游返回的错误正文（JSON 文本，已脱敏、限长），仅供排查展示。 */
    readonly detail?: string
  ) {
    super(message)
    this.name = 'AnthropicClientError'
  }
}

export class AnthropicLlmClient implements LlmClient {
  constructor(
    private readonly client: Anthropic,
    private readonly defaultModel: string,
    private readonly defaultMaxTokens: number | null
  ) {}

  async complete(request: LlmRequest): Promise<LlmResponse> {
    try {
      const params = this.createParams(request)
      if (params.max_tokens > NON_STREAMING_MAX_TOKENS) {
        return await this.collectStream(params, request.signal)
      }
      return mapResponse(await this.client.messages.create(params, { signal: request.signal }))
    } catch (error) {
      throw normalizeError(error)
    }
  }

  async stream(
    request: LlmRequest,
    onText?: (delta: string) => void,
    onThinking?: (delta: string) => void
  ): Promise<LlmResponse> {
    try {
      return await this.collectStream(this.createParams(request), request.signal, onText, onThinking)
    } catch (error) {
      throw normalizeError(error)
    }
  }

  /**
   * 自行累积流事件，而不用 SDK 的 `stream().finalMessage()`：SDK 会在流内部解析工具参数，
   * 兼容服务重复发送参数流时会在流中途抛错导致整轮失败；这里解析失败时降级处理。
   */
  private async collectStream(
    params: MessageCreateParamsNonStreaming,
    signal: AbortSignal | undefined,
    onText?: (delta: string) => void,
    onThinking?: (delta: string) => void
  ): Promise<LlmResponse> {
    const events = await this.client.messages.create({ ...params, stream: true }, { signal })
    let id = ''
    let model = params.model
    let stopReason: LlmResponse['stopReason'] = null
    let inputTokens = 0
    let outputTokens = 0
    const blocks = new Map<number, { block: LlmOutputBlock; json: string }>()

    for await (const event of events) {
      switch (event.type) {
        case 'message_start':
          id = event.message.id
          model = event.message.model
          inputTokens = event.message.usage.input_tokens
          outputTokens = event.message.usage.output_tokens
          break
        case 'content_block_start': {
          const start = event.content_block
          if (start.type === 'text') {
            blocks.set(event.index, { block: { type: 'text', text: '' }, json: '' })
          } else if (start.type === 'thinking') {
            blocks.set(event.index, { block: { type: 'thinking', thinking: '', signature: '' }, json: '' })
          } else if (start.type === 'tool_use') {
            blocks.set(event.index, {
              block: { type: 'tool_use', id: start.id, name: start.name, input: {} },
              json: ''
            })
          }
          break
        }
        case 'content_block_delta': {
          const entry = blocks.get(event.index)
          if (!entry) break
          const { delta } = event
          if (delta.type === 'text_delta' && entry.block.type === 'text') {
            entry.block.text += delta.text
            onText?.(delta.text)
          } else if (delta.type === 'thinking_delta' && entry.block.type === 'thinking') {
            entry.block.thinking += delta.thinking
            onThinking?.(delta.thinking)
          } else if (delta.type === 'signature_delta' && entry.block.type === 'thinking') {
            entry.block.signature = delta.signature
          } else if (delta.type === 'input_json_delta') {
            entry.json += delta.partial_json
          }
          break
        }
        case 'message_delta':
          stopReason = event.delta.stop_reason ?? stopReason
          outputTokens = event.usage.output_tokens
          break
        default:
          break
      }
    }

    const content = [...blocks.entries()]
      .sort(([a], [b]) => a - b)
      .map(([, entry]) => {
        if (entry.block.type === 'tool_use') entry.block.input = parseToolInput(entry.json)
        return entry.block
      })
    return { id, model, stopReason, content, usage: { inputTokens, outputTokens } }
  }

  private createParams(request: LlmRequest): MessageCreateParamsNonStreaming {
    const maxTokens = request.maxTokens ?? this.defaultMaxTokens ?? ANTHROPIC_UNLIMITED_MAX_TOKENS
    if (!Number.isInteger(maxTokens) || maxTokens < 1) {
      throw new AnthropicClientError('config', 'maxTokens 必须是正整数', false)
    }

    return {
      model: request.model ?? this.defaultModel,
      max_tokens: maxTokens,
      messages: request.messages.map(toMessageParam),
      ...(request.system !== undefined ? { system: request.system } : {}),
      ...(request.tools && request.tools.length > 0
        ? { tools: request.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            input_schema: tool.parameters as Tool.InputSchema
          })) }
        : {}),
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      ...(request.effort !== undefined ? { output_config: { effort: request.effort } } : {})
    } as MessageCreateParamsNonStreaming
  }
}

export function createAnthropicClient(options: AnthropicClientOptions = {}): AnthropicLlmClient {
  loadEnvironment(options.envPath)
  const model = options.model ?? process.env.ANTHROPIC_MODEL
  if (!model) {
    throw new AnthropicClientError('config', '缺少 ANTHROPIC_MODEL 配置', false)
  }
  const maxTokens = options.maxTokens === undefined ? readMaxTokens() : options.maxTokens
  if (maxTokens !== null && (!Number.isInteger(maxTokens) || maxTokens < 1)) {
    throw new AnthropicClientError('config', 'ANTHROPIC_MAX_TOKENS 必须是正整数', false)
  }

  if (options.client) {
    return new AnthropicLlmClient(options.client, model, maxTokens)
  }
  const apiKey = options.apiKey ?? process.env.ANTHROPIC_API_KEY
  if (!apiKey) {
    throw new AnthropicClientError('config', '缺少 ANTHROPIC_API_KEY 配置', false)
  }
  const baseURL = options.baseURL ?? process.env.ANTHROPIC_BASE_URL
  return new AnthropicLlmClient(
    new Anthropic({ apiKey, ...(baseURL ? { baseURL } : {}) }),
    model,
    maxTokens
  )
}

function toMessageParam(message: LlmRequest['messages'][number]): MessageParam {
  return {
    role: message.role,
    content: typeof message.content === 'string'
      ? message.content
      : message.content.flatMap((block): ContentBlockParam[] => {
          switch (block.type) {
            case 'image':
              return [{ type: 'image', source: { type: 'base64', media_type: block.mediaType, data: block.data } }]
            case 'text':
              return [{ type: 'text', text: block.text }]
            // 没有签名的思考块（来自其他协议）无法回传给 Anthropic
            case 'thinking':
              return block.signature
                ? [{ type: 'thinking', thinking: block.thinking, signature: block.signature }]
                : []
            case 'tool_use':
              return [{
                type: 'tool_use',
                id: block.id,
                name: block.name,
                input: block.input
              }]
            case 'tool_result':
              return [{
                type: 'tool_result',
                tool_use_id: block.toolUseId,
                content: block.content,
                ...(block.isError !== undefined ? { is_error: block.isError } : {})
              }]
          }
        })
  } as MessageParam
}

function mapResponse(message: Message): LlmResponse {
  return {
    id: message.id,
    model: message.model,
    stopReason: message.stop_reason,
    content: message.content.flatMap((block): LlmOutputBlock[] => {
      if (block.type === 'text') return [{ type: 'text' as const, text: block.text }]
      if (block.type === 'thinking') {
        return [{ type: 'thinking' as const, thinking: block.thinking, signature: block.signature }]
      }
      if (block.type === 'tool_use') {
        return [{
          type: 'tool_use' as const,
          id: block.id,
          name: block.name,
          input: block.input
        }]
      }
      return []
    }),
    usage: {
      inputTokens: message.usage.input_tokens,
      outputTokens: message.usage.output_tokens
    }
  }
}

/**
 * 解析工具参数。部分兼容服务会把同一个工具调用的参数流重复发送（得到 `{...}{...}`），
 * 此时取第一个完整的 JSON 值；仍无法解析则保留原始文本，交给工具执行层报参数错误。
 */
export function parseToolInput(json: string): unknown {
  if (!json.trim()) return {}
  try {
    return JSON.parse(json)
  } catch {
    const first = firstJsonValue(json)
    if (first !== undefined) {
      try {
        return JSON.parse(first)
      } catch {
        // 保留原文
      }
    }
    return json
  }
}

/** 截取文本开头第一个括号配平的 JSON 对象/数组。 */
function firstJsonValue(text: string): string | undefined {
  const start = text.search(/\S/)
  if (start < 0 || (text[start] !== '{' && text[start] !== '[')) return undefined
  let depth = 0
  let inString = false
  for (let i = start; i < text.length; i++) {
    const ch = text[i]
    if (inString) {
      if (ch === '\\') i++
      else if (ch === '"') inString = false
    } else if (ch === '"') {
      inString = true
    } else if (ch === '{' || ch === '[') {
      depth++
    } else if (ch === '}' || ch === ']') {
      depth--
      if (depth === 0) return text.slice(start, i + 1)
    }
  }
  return undefined
}

function loadEnvironment(envPath: string | false | undefined): void {
  if (envPath === false) return
  const filePath = resolve(envPath ?? '.env')
  if (existsSync(filePath)) loadEnvFile(filePath)
}

function readMaxTokens(): number {
  const value = process.env.ANTHROPIC_MAX_TOKENS
  return value === undefined ? DEFAULT_MAX_TOKENS : Number(value)
}

function normalizeError(error: unknown): AnthropicClientError {
  if (error instanceof AnthropicClientError) return error
  if (error instanceof APIUserAbortError || (error instanceof Error && error.name === 'AbortError')) {
    return new AnthropicClientError('aborted', 'Anthropic 请求已取消', false)
  }
  if (error instanceof APIConnectionTimeoutError) {
    return new AnthropicClientError('timeout', 'Anthropic 请求超时', true)
  }
  if (error instanceof APIConnectionError) {
    return new AnthropicClientError('network', '无法连接 Anthropic 服务', true)
  }
  if (error instanceof APIError) {
    const status = error.status
    const detail = describeUpstream(error)
    if (status === 401) return new AnthropicClientError('authentication', 'Anthropic 身份验证失败', false, status, detail)
    if (status === 403) return new AnthropicClientError('permission', '没有权限调用 Anthropic 服务', false, status, detail)
    if (status === 404) return new AnthropicClientError('not_found', 'Anthropic 模型或接口不存在', false, status, detail)
    if (status === 408) return new AnthropicClientError('timeout', 'Anthropic 请求超时', true, status, detail)
    if (status === 429) return new AnthropicClientError('rate_limit', 'Anthropic 请求频率受限', true, status, detail)
    if (status === 400 || status === 422) {
      return new AnthropicClientError('invalid_request', 'Anthropic 请求参数无效', false, status, detail)
    }
    return new AnthropicClientError(
      'api',
      'Anthropic 服务返回错误',
      status !== undefined && status >= 500,
      status,
      detail
    )
  }
  // SDK 自己抛出的非 HTTP 错误（如参数组合不被允许），信息不含密钥与响应正文，保留原因便于排查
  if (error instanceof AnthropicError && error.message) {
    return new AnthropicClientError('api', `Anthropic 请求失败：${error.message}`, false)
  }
  return new AnthropicClientError('api', 'Anthropic 请求失败', false)
}
