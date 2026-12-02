import type { LlmClient } from '../../llm/index.js'

const PROBE_TIMEOUT_MS = 45_000

export interface ProbeResult {
  ok: boolean
  latencyMs: number
  /** 首个文本或思考增量到达的时间；没有流式增量时为 null。 */
  firstTokenMs: number | null
  model: string | null
  stopReason: string | null
  /** 回复文本的开头，便于确认确实是模型在回答。 */
  reply: string
  thinking: { seen: boolean; chars: number }
  usage: { inputTokens: number; outputTokens: number } | null
  /** 非流式调用（命令审核、对话压缩、总结使用）；流式失败时不再测，为 null。 */
  nonStream: { ok: boolean; latencyMs: number } | null
  error?: { code: string; status?: number; message: string; hint: string; detail?: string }
}

const HINTS: Record<string, string> = {
  authentication: 'API Key 无效，或与 Base URL 不属于同一个服务',
  permission: '这个 Key 没有调用该模型的权限',
  not_found: '模型名不存在，或 Base URL 路径不对',
  invalid_request: '请求被拒绝：常见原因是模型名不对、最大输出超过模型上限（可先改成具体数值，如 16000），或服务端不支持推理强度参数',
  rate_limit: '触发了频率或额度限制，稍后再试，并检查账户余额',
  timeout: `${PROBE_TIMEOUT_MS / 1000} 秒内没有完成，检查网络与 Base URL 是否可达`,
  network: '无法连接到服务，检查 Base URL、代理和网络',
  api: '服务端返回错误，稍后重试'
}

/**
 * 用一条极小的流式请求检查配置是否可用。
 * 走与 Agent 相同的 stream 路径并带上 effort，所以能提前暴露「不限制输出」或推理强度被服务端拒绝的情况。
 * 错误信息来自适配层，已不含密钥与响应正文。
 */
export async function probeClient(client: LlmClient, timeoutMs = PROBE_TIMEOUT_MS): Promise<ProbeResult> {
  const startedAt = Date.now()
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)

  let firstTokenMs: number | null = null
  let thinkingChars = 0
  const markFirst = () => { firstTokenMs ??= Date.now() - startedAt }

  try {
    const response = await client.stream(
      {
        messages: [{ role: 'user', content: '请只回复 OK。' }],
        effort: 'low',
        signal: controller.signal
      },
      () => markFirst(),
      (delta) => {
        markFirst()
        thinkingChars += delta.length
      }
    )
    const reply = response.content
      .flatMap((block) => (block.type === 'text' ? [block.text] : []))
      .join('')
      .trim()
    const thinkingBlockChars = response.content.reduce(
      (sum, block) => sum + (block.type === 'thinking' ? block.thinking.length : 0),
      0
    )
    const chars = Math.max(thinkingChars, thinkingBlockChars)
    const streamLatency = Date.now() - startedAt
    const nonStreamStartedAt = Date.now()
    const nonStreamError = await checkNonStream(client, timeoutMs)
    const nonStream = { ok: !nonStreamError, latencyMs: Date.now() - nonStreamStartedAt }
    return {
      ok: !nonStreamError,
      latencyMs: streamLatency,
      firstTokenMs,
      model: response.model || null,
      stopReason: response.stopReason,
      reply: reply.slice(0, 80),
      thinking: { seen: chars > 0, chars },
      usage: response.usage,
      nonStream,
      ...(nonStreamError ? { error: nonStreamError } : {})
    }
  } catch (error) {
    return {
      ok: false,
      latencyMs: Date.now() - startedAt,
      firstTokenMs,
      model: null,
      stopReason: null,
      reply: '',
      thinking: { seen: thinkingChars > 0, chars: thinkingChars },
      usage: null,
      nonStream: null,
      error: toProbeError(error, timedOut)
    }
  } finally {
    clearTimeout(timer)
  }
}

/** 非流式再发一条极小请求，使用客户端的默认输出上限（与压缩、总结一致）；失败时返回错误。 */
async function checkNonStream(client: LlmClient, timeoutMs: number): Promise<ProbeResult['error'] | undefined> {
  const controller = new AbortController()
  let timedOut = false
  const timer = setTimeout(() => {
    timedOut = true
    controller.abort()
  }, timeoutMs)
  try {
    await client.complete({
      messages: [{ role: 'user', content: '请只回复 OK。' }],
      effort: 'low',
      signal: controller.signal
    })
    return undefined
  } catch (error) {
    const failure = toProbeError(error, timedOut)
    return { ...failure, message: `非流式调用失败：${failure.message}` }
  } finally {
    clearTimeout(timer)
  }
}

function toProbeError(error: unknown, timedOut: boolean): NonNullable<ProbeResult['error']> {
  const raw = error as { code?: unknown; status?: unknown; message?: unknown; detail?: unknown }
  const code = timedOut ? 'timeout' : typeof raw.code === 'string' ? raw.code : 'api'
  return {
    code,
    ...(typeof raw.status === 'number' ? { status: raw.status } : {}),
    message: timedOut ? '请求超时' : typeof raw.message === 'string' ? raw.message : '请求失败',
    hint: HINTS[code] ?? '',
    ...(typeof raw.detail === 'string' ? { detail: raw.detail } : {})
  }
}
