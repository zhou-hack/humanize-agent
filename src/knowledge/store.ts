import { resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL, embedQuery, EmbedderUnavailableError } from './embedder.js'

export const DEFAULT_KNOWLEDGE_PATH = resolve(process.cwd(), 'furuan_vartixDB/knowledge.db')

export interface KnowledgeMatch {
  entryId: string
  title: string | null
  content: string
  score: number
}

export interface KnowledgeSource {
  search(question: string, limit?: number): Promise<KnowledgeMatch[]>
  warmup(): Promise<void>
}

interface KnowledgeChunk {
  entry_id: string
  title: string | null
  chunk_index: number
  content: string
  embedding: Uint8Array
}

/** 关键词命中折算到相似度刻度上的系数：标题命中计 3 倍词长，正文命中计 1 倍词长 */
const KEYWORD_SCALE = 0.04

const STOP_WORDS = new Set([
  '可以', '怎么', '怎样', '什么', '一下', '我们', '你们', '他们', '这个', '那个', '如何', '请问',
  '需要', '应该', '知道', '告诉', '办理', '相关', '事情', '问题', 'the', 'and', 'for', 'what', 'how'
])

const SINGLE_STOP_CHARS = new Set('的了是在有和我就你他她它们吗呢吧与或及被把对从到为也都还')

export class KnowledgeStore implements KnowledgeSource {
  private readonly db: DatabaseSync
  private vectorChecked = false
  private vectorUsable = false
  private warned = false

  constructor(options: { path?: string } = {}) {
    this.db = new DatabaseSync(options.path ?? DEFAULT_KNOWLEDGE_PATH, { readOnly: true })
    this.db.exec('PRAGMA query_only = ON; PRAGMA busy_timeout = 1000;')
  }

  /** 提前加载嵌入模型，让第一次提问不用等模型启动；失败不影响服务启动 */
  async warmup(): Promise<void> {
    if (!this.checkVectorMetadata()) throw new Error('知识库向量元信息与当前嵌入模型不一致')
    await embedQuery('预热')
  }

  async search(question: string, limit = 3): Promise<KnowledgeMatch[]> {
    let rows: KnowledgeChunk[]
    try {
      rows = this.loadChunks()
    } catch (error) {
      this.warn(`读取知识库失败，本次不参考知识库：${messageOf(error)}`)
      return []
    }
    if (!rows.length) return []

    const keywords = extractKeywords(question)
    let query: Float32Array | undefined
    if (this.checkVectorMetadata()) {
      try {
        query = await embedQuery(question)
      } catch (error) {
        this.warn(`嵌入模型不可用，改用关键词检索：${messageOf(error)}`)
      }
    }

    // 向量相似度区分“意思相近”，关键词命中区分“确实提到了这件事”，两者相加后排序
    let scored = rows.map((row) => {
      const title = normalize(row.title ?? '')
      const content = normalize(row.content)
      let keywordScore = 0
      for (const keyword of keywords) {
        if (title.includes(keyword)) keywordScore += keyword.length * 3
        if (content.includes(keyword)) keywordScore += keyword.length
      }
      let cosine = 0
      if (query) {
        const vector = decodeVector(row.embedding)
        if (vector && vector.length === query.length) cosine = dot(query, vector)
      }
      return { row, keywordScore, cosine }
    })

    // 没有向量时退回纯关键词检索，只保留有实质命中的条目
    if (!query) scored = scored.filter((item) => item.keywordScore > 1)

    const ranked = scored.sort((left, right) =>
      right.cosine + right.keywordScore * KEYWORD_SCALE - (left.cosine + left.keywordScore * KEYWORD_SCALE) ||
      left.row.entry_id.localeCompare(right.row.entry_id) ||
      left.row.chunk_index - right.row.chunk_index
    )

    const seen = new Set<string>()
    const matches: KnowledgeMatch[] = []
    for (const { row, keywordScore, cosine } of ranked) {
      if (seen.has(row.entry_id)) continue
      seen.add(row.entry_id)
      matches.push({
        entryId: row.entry_id,
        title: row.title,
        content: row.content,
        score: Number((cosine + keywordScore * KEYWORD_SCALE).toFixed(4))
      })
      if (matches.length >= limit) break
    }
    return matches
  }

  close(): void {
    this.db.close()
  }

  private loadChunks(): KnowledgeChunk[] {
    return this.db.prepare(`
      SELECT c.entry_id, e.title, c.chunk_index, c.content, c.embedding
      FROM knowledge_chunks c
      JOIN knowledge_entries e ON e.id = c.entry_id
      WHERE e.audience = 'student'
    `).all() as unknown as KnowledgeChunk[]
  }

  /** 知识库必须是用同一个模型、同一种格式生成的向量 */
  private checkVectorMetadata(): boolean {
    if (this.vectorChecked) return this.vectorUsable
    this.vectorChecked = true
    try {
      const row = this.db.prepare('SELECT model_key, dimensions, vector_format FROM knowledge_embedding WHERE id = 1')
        .get() as { model_key?: string; dimensions?: number; vector_format?: string } | undefined
      this.vectorUsable = Boolean(
        row?.model_key?.startsWith(`${EMBEDDING_MODEL}@`)
        && row.dimensions === EMBEDDING_DIMENSIONS
        && row.vector_format === 'float32le-cosine-v1'
      )
    } catch {
      this.vectorUsable = false
    }
    if (!this.vectorUsable) this.warn('知识库向量与当前嵌入模型不一致，改用关键词检索')
    return this.vectorUsable
  }

  private warn(message: string): void {
    if (this.warned) return
    this.warned = true
    process.stderr.write(`警告：${message}\n`)
  }
}

function extractKeywords(question: string): string[] {
  const segmenter = new Intl.Segmenter('zh-CN', { granularity: 'word' })
  const parts = Array.from(segmenter.segment(normalize(question.slice(0, 256))))
    .filter((part) => part.isWordLike)
    .map((part) => part.segment.trim())
  const keywords: string[] = []
  const seen = new Set<string>()
  for (const word of parts) {
    // 分词器会把“校园卡”切成“校园/卡”，单字单独保留，不与相邻字强行拼成不存在的词
    if (!word || STOP_WORDS.has(word) || seen.has(word)) continue
    const length = Array.from(word).length
    if (length === 1 && !(/^[\u3400-\u9fff]$/u.test(word) && !SINGLE_STOP_CHARS.has(word))) continue
    seen.add(word)
    keywords.push(word)
    if (keywords.length === 6) break
  }
  return keywords
}

function decodeVector(blob: Uint8Array): Float32Array | undefined {
  if (blob.byteLength !== EMBEDDING_DIMENSIONS * 4) return undefined
  const buffer = blob.buffer.slice(blob.byteOffset, blob.byteOffset + blob.byteLength)
  return new Float32Array(buffer)
}

function dot(left: Float32Array, right: Float32Array): number {
  let sum = 0
  for (let index = 0; index < left.length; index += 1) sum += (left[index] as number) * (right[index] as number)
  return sum
}

function normalize(text: string): string {
  return text.normalize('NFKC').toLowerCase()
}

function messageOf(error: unknown): string {
  if (error instanceof EmbedderUnavailableError && error.cause !== undefined) {
    return `${error.message}（${messageOf(error.cause)}）`
  }
  return error instanceof Error ? error.message : String(error)
}
