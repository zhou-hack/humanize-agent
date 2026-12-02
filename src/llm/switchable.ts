import type { LlmClient, LlmRequest, LlmResponse } from './types.js'

export const LLM_NOT_CONFIGURED_MESSAGE = '尚未配置模型，请先在设置中填写协议、模型名和 API Key'

/** 运行期可替换底层客户端的代理；未配置时调用会得到明确的错误提示。 */
export class SwitchableLlmClient implements LlmClient {
  private current: LlmClient | null

  constructor(initial: LlmClient | null = null) {
    this.current = initial
  }

  get configured(): boolean {
    return this.current !== null
  }

  set(client: LlmClient | null): void {
    this.current = client
  }

  async complete(request: LlmRequest): Promise<LlmResponse> {
    return this.require().complete(request)
  }

  async stream(
    request: LlmRequest,
    onText?: (delta: string) => void,
    onThinking?: (delta: string) => void
  ): Promise<LlmResponse> {
    return this.require().stream(request, onText, onThinking)
  }

  private require(): LlmClient {
    if (!this.current) throw new Error(LLM_NOT_CONFIGURED_MESSAGE)
    return this.current
  }
}
