import type { LlmClient, LlmRequest, LlmResponse } from './types.js'

/**
 * 让同一个客户端（协议、Key、接口模式不变）固定使用指定的模型名。
 * 用于未单独配置档案的成员：沿用主管的客户端，只换模型名。
 */
export function withModel(client: LlmClient, model: string): LlmClient {
  const override = (request: LlmRequest): LlmRequest => ({ ...request, model })
  return {
    complete: (request): Promise<LlmResponse> => client.complete(override(request)),
    stream: (request, onText, onThinking): Promise<LlmResponse> =>
      client.stream(override(request), onText, onThinking)
  }
}
