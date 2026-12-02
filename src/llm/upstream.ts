const MAX_DETAIL_CHARS = 2000

/**
 * 把上游服务返回的错误正文整理成可展示的 JSON 文本。
 * 优先使用 SDK 解析好的 `error` 对象，没有时退回错误信息；疑似密钥的内容会被遮蔽，并限制长度。
 */
export function describeUpstream(error: unknown): string | undefined {
  const raw = error as { error?: unknown; message?: unknown } | null
  const body = raw?.error ?? (typeof raw?.message === 'string' ? raw.message : undefined)
  if (body === undefined || body === null || body === '') return undefined

  let text: string
  try {
    text = typeof body === 'string' ? body : JSON.stringify(body, null, 2)
  } catch {
    return undefined
  }
  text = redact(text)
  return text.length > MAX_DETAIL_CHARS ? `${text.slice(0, MAX_DETAIL_CHARS)}…（已截断）` : text
}

/** 遮蔽疑似 API Key / Bearer 令牌，避免经上游回显或日志泄露。 */
export function redact(text: string): string {
  return text
    .replace(/\bsk-[A-Za-z0-9_-]{6,}/g, 'sk-…')
    .replace(/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer …')
}
