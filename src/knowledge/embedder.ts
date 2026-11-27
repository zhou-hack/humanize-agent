import { resolve } from 'node:path'
import { env, pipeline, type FeatureExtractionPipeline } from '@huggingface/transformers'

/** 必须与生成知识库向量时使用的模型一致，否则相似度没有意义 */
export const EMBEDDING_MODEL = 'Xenova/multilingual-e5-small'
export const EMBEDDING_DIMENSIONS = 384
/** e5 系列模型要求查询文本带这个前缀（知识库侧的文本带 passage: 前缀） */
const QUERY_PREFIX = 'query: '

// 模型站在国内访问不稳定，默认走镜像，可用环境变量 HF_ENDPOINT 覆盖
env.remoteHost = `${(process.env.HF_ENDPOINT ?? 'https://hf-mirror.com/').replace(/\/+$/, '')}/`
// 默认缓存位置在 node_modules 里，重装依赖就会丢；改放到知识库旁边，随项目一起部署
env.cacheDir = resolve(process.cwd(), 'furuan_vartixDB/models')

const LOAD_TIMEOUT_MS = 60_000
const EMBED_TIMEOUT_MS = 10_000
const RETRY_DELAY_MS = 5 * 60_000

let loading: Promise<FeatureExtractionPipeline> | undefined
let unavailableUntil = 0

export class EmbedderUnavailableError extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message)
    this.name = 'EmbedderUnavailableError'
  }
}

/** 把问题文本转成归一化向量；模型不可用时抛出 EmbedderUnavailableError */
export async function embedQuery(text: string): Promise<Float32Array> {
  if (Date.now() < unavailableUntil) {
    throw new EmbedderUnavailableError('嵌入模型暂不可用，稍后重试')
  }

  loading ??= pipeline('feature-extraction', EMBEDDING_MODEL, {
    dtype: 'q8'
  }).catch((error: unknown) => {
    // 加载失败（例如离线部署时下载不到模型）后先退避一段时间，避免每次提问都卡在重试上
    loading = undefined
    unavailableUntil = Date.now() + RETRY_DELAY_MS
    throw new EmbedderUnavailableError('嵌入模型加载失败', error)
  })

  let extractor: FeatureExtractionPipeline
  try {
    extractor = await withTimeout(loading, LOAD_TIMEOUT_MS)
  } catch (error) {
    throw error instanceof EmbedderUnavailableError
      ? error
      : new EmbedderUnavailableError('嵌入模型加载超时', error)
  }

  try {
    const output = await withTimeout(
      extractor(`${QUERY_PREFIX}${text}`, { pooling: 'mean', normalize: true }),
      EMBED_TIMEOUT_MS
    )
    return Float32Array.from(output.data as Float32Array)
  } catch (error) {
    throw new EmbedderUnavailableError('问题向量计算失败', error)
  }
}

function withTimeout<T>(pending: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout')), timeoutMs)
    timer.unref()
    pending.then(
      (value) => {
        clearTimeout(timer)
        resolve(value)
      },
      (error: unknown) => {
        clearTimeout(timer)
        reject(error)
      }
    )
  })
}
