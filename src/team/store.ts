import type { DatabaseSync } from 'node:sqlite'
import type { MemoryStore } from '../memory/store.js'
import type { TeamMessage, WorkerStatus } from './types.js'

const STEP_CONTENT_CHARS = 2000

export type TeamRunStatus = 'running' | 'done' | 'aborted'

export interface TeamRunRecord {
  id: string
  conversationId: string | null
  task: string
  status: TeamRunStatus
  createdAt: number
  endedAt: number | null
}

export interface TeamAgentRecord {
  id: string
  teamRunId: string
  role: string
  model: string
  instructions: string
  deliverable: string
  tools: string[]
  status: WorkerStatus
  tainted: boolean
  inputTokens: number
  outputTokens: number
  createdAt: number
  endedAt: number | null
}

export interface AgentStepRecord {
  teamRunId: string
  agentId: string
  round: number
  kind: 'tool_call' | 'tool_result'
  name: string
  content: string
  createdAt: number
}

/** 主管对一次交付的评价，团队履历的数据来源。 */
export interface AgentReviewRecord {
  teamRunId: string
  agentId: string
  /** 被评价的模型（成员交付时实际使用的模型）。 */
  model: string
  taskTag: string
  accepted: boolean
  /** 1-5。 */
  score: number
  /** 这个成员被介入的次数。 */
  interventions: number
  tokens: number
  /** 按模型单价估算的费用（美元）；没填单价时为 null。 */
  cost: number | null
  durationMs: number
  /** 一句经验。 */
  lesson: string
  /** 写经验时主管是否读过不可信内容；注入提示时会注明经验可能受外部内容影响。 */
  lessonTainted: boolean
  /** 审查这次交付的模型；没有请求审查时为 null。 */
  reviewerModel: string | null
  /** 是否采纳了审查意见；没有审查时为 null。 */
  reviewAdopted: boolean | null
  createdAt: number
}

/** 一个模型在各类任务上的履历汇总。 */
export interface ModelRecordSummary {
  model: string
  reviews: number
  accepted: number
  avgScore: number
  avgInterventions: number
  avgTokens: number
  /** 有单价的评价才计入；没有任何单价时为 null。 */
  avgCost: number | null
  tags: Array<{ tag: string; reviews: number; accepted: number }>
  /** 最近几条经验，新的在前。 */
  lessons: Array<{ text: string; tainted: boolean }>
}

/** 一次团队运行的完整回放：成员、轨迹、评价与频道消息。 */
export interface TeamRunReplay {
  run: TeamRunRecord
  agents: Array<TeamAgentRecord & { steps: AgentStepRecord[]; review: AgentReviewRecord | null }>
  messages: TeamMessage[]
}

const LESSONS_PER_MODEL = 3
const RECORD_SCAN_LIMIT = 500

/** 团队记录：与记忆模块同库，供事后回看成员轨迹与频道消息。 */
export class TeamStore {
  private readonly db: DatabaseSync

  constructor(memory: MemoryStore) {
    this.db = memory.database
    this.initialize()
  }

  startRun(run: TeamRunRecord): void {
    this.db.prepare(`
      INSERT INTO team_runs (id, conversation_id, task, status, created_at, ended_at)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(run.id, run.conversationId, run.task, run.status, run.createdAt, run.endedAt)
  }

  endRun(id: string, status: TeamRunStatus, endedAt: number): void {
    this.db.prepare('UPDATE team_runs SET status = ?, ended_at = ? WHERE id = ?').run(status, endedAt, id)
  }

  addAgent(agent: TeamAgentRecord): void {
    this.db.prepare(`
      INSERT INTO team_agents (
        id, team_run_id, role, model, instructions, deliverable, tools,
        status, tainted, input_tokens, output_tokens, created_at, ended_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      agent.id,
      agent.teamRunId,
      agent.role,
      agent.model,
      agent.instructions,
      agent.deliverable,
      JSON.stringify(agent.tools),
      agent.status,
      agent.tainted ? 1 : 0,
      agent.inputTokens,
      agent.outputTokens,
      agent.createdAt,
      agent.endedAt
    )
  }

  updateAgent(
    id: string,
    patch: Partial<Pick<TeamAgentRecord, 'status' | 'model' | 'tainted' | 'inputTokens' | 'outputTokens' | 'endedAt'>>
  ): void {
    const sets: string[] = []
    const values: Array<string | number | null> = []
    if (patch.status !== undefined) {
      sets.push('status = ?')
      values.push(patch.status)
    }
    if (patch.model !== undefined) {
      sets.push('model = ?')
      values.push(patch.model)
    }
    if (patch.tainted !== undefined) {
      sets.push('tainted = ?')
      values.push(patch.tainted ? 1 : 0)
    }
    if (patch.inputTokens !== undefined) {
      sets.push('input_tokens = ?')
      values.push(patch.inputTokens)
    }
    if (patch.outputTokens !== undefined) {
      sets.push('output_tokens = ?')
      values.push(patch.outputTokens)
    }
    if (patch.endedAt !== undefined) {
      sets.push('ended_at = ?')
      values.push(patch.endedAt)
    }
    if (sets.length === 0) return
    this.db.prepare(`UPDATE team_agents SET ${sets.join(', ')} WHERE id = ?`).run(...values, id)
  }

  addMessage(message: TeamMessage): void {
    this.db.prepare(`
      INSERT INTO team_messages (id, team_run_id, sender, recipient, kind, content, tainted, reply_to, private, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      message.id,
      message.teamRunId,
      message.from,
      // 接收方：'all' 或 id 数组
      JSON.stringify(message.to),
      message.kind,
      message.content,
      message.tainted ? 1 : 0,
      message.replyTo ?? null,
      message.private ? 1 : 0,
      message.createdAt
    )
  }

  /** 一次团队运行的全部频道消息，按时间顺序。 */
  listMessages(teamRunId: string): TeamMessage[] {
    return this.db.prepare('SELECT * FROM team_messages WHERE team_run_id = ? ORDER BY created_at, rowid')
      .all(teamRunId)
      .map((row) => {
        const value = row as Record<string, unknown>
        return {
          id: value.id as string,
          teamRunId: value.team_run_id as string,
          from: value.sender as string,
          to: JSON.parse(value.recipient as string) as TeamMessage['to'],
          kind: value.kind as TeamMessage['kind'],
          content: value.content as string,
          tainted: value.tainted === 1,
          createdAt: value.created_at as number,
          ...(value.reply_to ? { replyTo: value.reply_to as string } : {}),
          ...(value.private === 1 ? { private: true } : {})
        }
      })
  }

  /** 成员轨迹的一步；内容超长时截断，只留排查所需的部分。 */
  appendStep(step: AgentStepRecord): void {
    const content = step.content.length > STEP_CONTENT_CHARS
      ? `${step.content.slice(0, STEP_CONTENT_CHARS)}…[已截断]`
      : step.content
    this.db.prepare(`
      INSERT INTO agent_steps (team_run_id, agent_id, round, kind, name, content, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(step.teamRunId, step.agentId, step.round, step.kind, step.name, content, step.createdAt)
  }

  addReview(review: AgentReviewRecord): void {
    this.db.prepare(`
      INSERT INTO agent_reviews (
        team_run_id, agent_id, model, task_tag, accepted, score, interventions,
        tokens, cost, duration_ms, lesson, lesson_tainted, reviewer_model, review_adopted, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      review.teamRunId,
      review.agentId,
      review.model,
      review.taskTag,
      review.accepted ? 1 : 0,
      review.score,
      review.interventions,
      review.tokens,
      review.cost,
      review.durationMs,
      review.lesson,
      review.lessonTainted ? 1 : 0,
      review.reviewerModel,
      review.reviewAdopted === null ? null : review.reviewAdopted ? 1 : 0,
      review.createdAt
    )
  }

  getReview(agentId: string): AgentReviewRecord | null {
    const row = this.db.prepare('SELECT * FROM agent_reviews WHERE agent_id = ?').get(agentId)
    return row ? toReview(row as Record<string, unknown>) : null
  }

  /** 按模型汇总履历：通过率、平均分、平均介入次数、平均用量与费用、按任务类型分组、最近的经验。 */
  modelRecords(): ModelRecordSummary[] {
    const rows = this.db.prepare('SELECT * FROM agent_reviews ORDER BY created_at DESC, id DESC LIMIT ?')
      .all(RECORD_SCAN_LIMIT)
      .map((row) => toReview(row as Record<string, unknown>))
    const byModel = new Map<string, AgentReviewRecord[]>()
    for (const review of rows) {
      const list = byModel.get(review.model)
      if (list) list.push(review)
      else byModel.set(review.model, [review])
    }
    const mean = (values: number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length
    return [...byModel.entries()].map(([model, list]) => {
      const costs = list.flatMap((review) => review.cost === null ? [] : [review.cost])
      const tags = new Map<string, { tag: string; reviews: number; accepted: number }>()
      for (const review of list) {
        const entry = tags.get(review.taskTag) ?? { tag: review.taskTag, reviews: 0, accepted: 0 }
        entry.reviews += 1
        if (review.accepted) entry.accepted += 1
        tags.set(review.taskTag, entry)
      }
      return {
        model,
        reviews: list.length,
        accepted: list.filter((review) => review.accepted).length,
        avgScore: mean(list.map((review) => review.score)),
        avgInterventions: mean(list.map((review) => review.interventions)),
        avgTokens: mean(list.map((review) => review.tokens)),
        avgCost: costs.length > 0 ? mean(costs) : null,
        tags: [...tags.values()].sort((a, b) => b.reviews - a.reviews),
        lessons: list
          .filter((review) => review.lesson)
          .slice(0, LESSONS_PER_MODEL)
          .map((review) => ({ text: review.lesson, tainted: review.lessonTainted }))
      }
    }).sort((a, b) => b.reviews - a.reviews)
  }

  /** 一个会话下的全部团队运行，按时间顺序，含成员、轨迹、评价与频道消息；供只读回看。 */
  replayForConversation(conversationId: string): TeamRunReplay[] {
    const runs = this.db.prepare('SELECT * FROM team_runs WHERE conversation_id = ? ORDER BY created_at, rowid')
      .all(conversationId)
      .map((row) => toRun(row as Record<string, unknown>))
    return runs.map((run) => ({
      run,
      agents: this.db.prepare('SELECT * FROM team_agents WHERE team_run_id = ? ORDER BY created_at, rowid')
        .all(run.id)
        .map((row) => {
          const agent = toAgent(row as Record<string, unknown>)
          return { ...agent, steps: this.listSteps(run.id, agent.id), review: this.getReview(agent.id) }
        }),
      messages: this.listMessages(run.id)
    }))
  }

  listSteps(teamRunId: string, agentId: string): AgentStepRecord[] {
    return this.db.prepare('SELECT * FROM agent_steps WHERE team_run_id = ? AND agent_id = ? ORDER BY id')
      .all(teamRunId, agentId)
      .map((row) => {
        const value = row as Record<string, unknown>
        return {
          teamRunId: value.team_run_id as string,
          agentId: value.agent_id as string,
          round: value.round as number,
          kind: value.kind as AgentStepRecord['kind'],
          name: value.name as string,
          content: value.content as string,
          createdAt: value.created_at as number
        }
      })
  }

  private initialize(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS team_runs (
        id TEXT PRIMARY KEY,
        conversation_id TEXT,
        task TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('running', 'done', 'aborted')),
        created_at INTEGER NOT NULL,
        ended_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS team_agents (
        id TEXT PRIMARY KEY,
        team_run_id TEXT NOT NULL REFERENCES team_runs(id) ON DELETE CASCADE,
        role TEXT NOT NULL,
        model TEXT NOT NULL,
        instructions TEXT NOT NULL,
        deliverable TEXT NOT NULL,
        tools TEXT NOT NULL,
        status TEXT NOT NULL,
        tainted INTEGER NOT NULL DEFAULT 0,
        input_tokens INTEGER NOT NULL DEFAULT 0,
        output_tokens INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        ended_at INTEGER
      );

      CREATE TABLE IF NOT EXISTS team_messages (
        id TEXT PRIMARY KEY,
        team_run_id TEXT NOT NULL REFERENCES team_runs(id) ON DELETE CASCADE,
        sender TEXT NOT NULL,
        recipient TEXT NOT NULL,
        kind TEXT NOT NULL,
        content TEXT NOT NULL,
        tainted INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agent_steps (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        team_run_id TEXT NOT NULL REFERENCES team_runs(id) ON DELETE CASCADE,
        agent_id TEXT NOT NULL,
        round INTEGER NOT NULL,
        kind TEXT NOT NULL,
        name TEXT NOT NULL,
        content TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agent_reviews (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        team_run_id TEXT NOT NULL REFERENCES team_runs(id) ON DELETE CASCADE,
        agent_id TEXT NOT NULL UNIQUE,
        model TEXT NOT NULL,
        task_tag TEXT NOT NULL,
        accepted INTEGER NOT NULL,
        score INTEGER NOT NULL,
        interventions INTEGER NOT NULL,
        tokens INTEGER NOT NULL,
        cost REAL,
        duration_ms INTEGER NOT NULL,
        lesson TEXT NOT NULL,
        lesson_tainted INTEGER NOT NULL DEFAULT 0,
        reviewer_model TEXT,
        review_adopted INTEGER,
        created_at INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS agent_reviews_model ON agent_reviews(model, created_at);
      CREATE INDEX IF NOT EXISTS agent_steps_run_agent
        ON agent_steps(team_run_id, agent_id, id);
      CREATE INDEX IF NOT EXISTS team_runs_conversation
        ON team_runs(conversation_id);
    `)

    // 已有库里的 team_messages 是旧结构：补上频道需要的两列
    const columns = this.db.prepare('PRAGMA table_info(team_messages)').all() as Array<{ name: string }>
    const names = new Set(columns.map((column) => column.name))
    if (!names.has('reply_to')) this.db.exec('ALTER TABLE team_messages ADD COLUMN reply_to TEXT')
    if (!names.has('private')) this.db.exec('ALTER TABLE team_messages ADD COLUMN private INTEGER NOT NULL DEFAULT 0')
  }
}

function toReview(value: Record<string, unknown>): AgentReviewRecord {
  return {
    teamRunId: value.team_run_id as string,
    agentId: value.agent_id as string,
    model: value.model as string,
    taskTag: value.task_tag as string,
    accepted: value.accepted === 1,
    score: value.score as number,
    interventions: value.interventions as number,
    tokens: value.tokens as number,
    cost: value.cost === null ? null : value.cost as number,
    durationMs: value.duration_ms as number,
    lesson: value.lesson as string,
    lessonTainted: value.lesson_tainted === 1,
    reviewerModel: (value.reviewer_model as string | null) ?? null,
    reviewAdopted: value.review_adopted === null ? null : value.review_adopted === 1,
    createdAt: value.created_at as number
  }
}

function toRun(value: Record<string, unknown>): TeamRunRecord {
  return {
    id: value.id as string,
    conversationId: (value.conversation_id as string | null) ?? null,
    task: value.task as string,
    status: value.status as TeamRunStatus,
    createdAt: value.created_at as number,
    endedAt: (value.ended_at as number | null) ?? null
  }
}

function toAgent(value: Record<string, unknown>): TeamAgentRecord {
  return {
    id: value.id as string,
    teamRunId: value.team_run_id as string,
    role: value.role as string,
    model: value.model as string,
    instructions: value.instructions as string,
    deliverable: value.deliverable as string,
    tools: JSON.parse(value.tools as string) as string[],
    status: value.status as WorkerStatus,
    tainted: value.tainted === 1,
    inputTokens: value.input_tokens as number,
    outputTokens: value.output_tokens as number,
    createdAt: value.created_at as number,
    endedAt: (value.ended_at as number | null) ?? null
  }
}
