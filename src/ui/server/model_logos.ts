import { readdir } from 'node:fs/promises'
import { resolve } from 'node:path'

export const DEFAULT_LOGO_DIRECTORY = resolve(process.cwd(), 'src/data/llm-logos')

export interface LogoInfo {
  /** 品牌名，显示在头像旁。 */
  brand: string
  /** 文件名（不含扩展名）。 */
  file: string
}

/**
 * 模型名 → 品牌 logo 的匹配规则。
 * 键是小写的模型名片段，按顺序匹配：先匹配到的优先，所以更具体的写在前面。
 * 图标随仓库提供，素材来源见 src/data/llm-logos/SOURCES.md。
 */
const LOGO_RULES: ReadonlyArray<readonly [fragment: string, brand: string, file: string]> = [
  ['claude', 'Claude', 'claude'],
  ['sonnet', 'Claude', 'claude'],
  ['opus', 'Claude', 'claude'],
  ['haiku', 'Claude', 'claude'],
  ['gpt', 'ChatGPT', 'chatgpt'],
  ['chatgpt', 'ChatGPT', 'chatgpt'],
  ['openai', 'ChatGPT', 'chatgpt'],
  ['o1', 'ChatGPT', 'chatgpt'],
  ['o3', 'ChatGPT', 'chatgpt'],
  ['o4', 'ChatGPT', 'chatgpt'],
  ['gemini', 'Gemini', 'gemini'],
  ['gemma', 'Gemma', 'gemma'],
  ['grok', 'Grok', 'grok'],
  ['llama', 'Llama', 'llama'],
  ['mistral', 'Mistral', 'mistral'],
  ['mixtral', 'Mistral', 'mistral'],
  ['codestral', 'Mistral', 'mistral'],
  ['command', 'Command', 'cohere'],
  ['cohere', 'Command', 'cohere'],
  ['deepseek', 'DeepSeek', 'deepseek'],
  ['glm', 'GLM', 'glm-zai'],
  ['zhipu', 'GLM', 'glm-zai'],
  ['zai', 'GLM', 'glm-zai'],
  ['minimax', 'MiniMax', 'minimax'],
  ['kimi', 'Kimi', 'kimi'],
  ['moonshot', 'Kimi', 'kimi'],
  ['mimo', 'MiMo', 'xiaomi-mimo'],
  ['xiaomi', 'MiMo', 'xiaomi-mimo'],
  ['qwen', 'Qwen', 'qwen'],
  ['qwq', 'Qwen', 'qwen'],
  ['doubao', '豆包', 'doubao'],
  ['hunyuan', '混元', 'hunyuan'],
  ['ernie', 'ERNIE', 'ernie'],
  ['wenxin', 'ERNIE', 'ernie'],
  ['step', 'Step', 'stepfun'],
  ['stepfun', 'Step', 'stepfun']
]

/** 按模型名找品牌 logo；没有匹配时返回 null。 */
export function matchLogo(model: string): LogoInfo | null {
  const name = model.trim().toLowerCase()
  if (!name) return null
  for (const [fragment, brand, file] of LOGO_RULES) {
    if (name.includes(fragment)) return { brand, file }
  }
  return null
}

/** 目录里实际存在的 logo 文件名（不含扩展名）；只认 PNG，与接口提供的格式一致。 */
export async function availableLogos(directory = DEFAULT_LOGO_DIRECTORY): Promise<Set<string>> {
  try {
    const entries = await readdir(directory, { withFileTypes: true })
    return new Set(
      entries
        .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith('.png'))
        .map((entry) => entry.name.slice(0, -4))
    )
  } catch {
    return new Set()
  }
}
