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
