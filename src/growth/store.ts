import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { ToolError } from '../tools/tool_calling/errors.js'
import { checkDate, correctedEvent, type GrowthEvent, type LifeQuestion } from './extract.js'

export interface GrowthQuery {
  from?: string
  to?: string
  kind?: GrowthEvent['kind']
  skill?: string
  goal?: string
  offset?: number
}

export class GrowthStore {
  constructor(readonly db: DatabaseSync) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS growth_jobs (
        message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
        attempts INTEGER NOT NULL DEFAULT 0,
        done INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS growth_pending ON growth_jobs(done, attempts);
      CREATE TABLE IF NOT EXISTS life_questions (
        message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
        evidence TEXT NOT NULL, question TEXT NOT NULL, snapshot TEXT
      );
      CREATE TABLE IF NOT EXISTS life_offers (
        id TEXT PRIMARY KEY, mode TEXT NOT NULL,
        turn_id INTEGER UNIQUE NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        source_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        evidence TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS life_source ON life_offers(source_id);
      CREATE TABLE IF NOT EXISTS life_excluded (
        message_id INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS growth_events (
        id INTEGER PRIMARY KEY,
        message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        date TEXT NOT NULL, kind TEXT NOT NULL, content TEXT NOT NULL,
        evidence TEXT NOT NULL, confidence REAL NOT NULL,
        UNIQUE(message_id, date, kind, content)
      );
      CREATE INDEX IF NOT EXISTS growth_dates ON growth_events(date, message_id);
      CREATE TABLE IF NOT EXISTS growth_edits (
        event_id INTEGER PRIMARY KEY REFERENCES growth_events(id) ON DELETE CASCADE,
        version INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS growth_skills (
        event_id INTEGER NOT NULL REFERENCES growth_events(id) ON DELETE CASCADE,
        name TEXT NOT NULL COLLATE NOCASE, level TEXT NOT NULL,
        PRIMARY KEY(event_id, name)
      );
      CREATE TABLE IF NOT EXISTS growth_goals (
        event_id INTEGER PRIMARY KEY REFERENCES growth_events(id) ON DELETE CASCADE,
        name TEXT NOT NULL, status TEXT NOT NULL
      );
    `)
    // 旧版建档来源可能已由摘要任务改名。只匹配同一时刻写入且未续聊的单条建档原话。
    db.exec(`UPDATE conversations SET source = 'growth'
      WHERE source IS NULL AND workspace IS NULL AND status = 'closed'
        AND id IN (
          SELECT m.conversation_id FROM messages m
          JOIN growth_events e ON e.message_id = m.id
          JOIN conversations c ON c.id = m.conversation_id
          WHERE m.role = 'user' AND m.created_at = c.created_at
            AND (m.text LIKE '学业背景：%' OR m.text LIKE '兴趣与实践：%' OR m.text LIKE '近期目标：%')
            AND instr(m.text, e.evidence) > 0
            AND NOT EXISTS (SELECT 1 FROM growth_jobs WHERE message_id = m.id)
            AND NOT EXISTS (SELECT 1 FROM messages other WHERE other.conversation_id = m.conversation_id AND other.id <> m.id)
        )`)
  }

  enqueue(id: number): void {
    this.db.prepare(`INSERT OR IGNORE INTO growth_jobs(message_id)
      SELECT id FROM messages WHERE id = ? AND role = 'user' AND trim(text) <> ''`).run(id)
  }

  next() {
    return this.db.prepare(`SELECT m.id, m.text, m.created_at FROM growth_jobs j
      JOIN messages m ON m.id = j.message_id
      WHERE j.done = 0 AND j.attempts < 3 AND m.role = 'user'
      ORDER BY j.attempts, j.message_id LIMIT 1`).get() as
      { id: number; text: string; created_at: number } | undefined
  }

  fail(id: number): void {
    this.db.prepare('UPDATE growth_jobs SET attempts = attempts + 1 WHERE message_id = ? AND done = 0').run(id)
  }

  initialize(input: Record<string, unknown>): void {
    const now = Date.now()
    const date = new Date(now - new Date(now).getTimezoneOffset() * 60000).toISOString().slice(0, 10)
    const events: GrowthEvent[] = []
    const lines: string[] = []
    const labels = { study: '学业背景', interest: '兴趣与实践', goal: '近期目标' }
    for (const kind of ['study', 'interest', 'goal'] as const) {
      const value = input[kind] ?? ''
      if (typeof value !== 'string' || value.length > (kind === 'goal' ? 120 : 240)) {
        throw new ToolError('invalid_args', '请检查' + labels[kind] + '的内容和长度')
      }
      const content = value.trim()
      if (!content) continue
      const goal = kind === 'goal' ? { name: content, status: 'active' } : undefined
      lines.push(labels[kind] + '：' + content)
      events.push(correctedEvent({ date, kind, content, goal }, content))
    }
    if (!events.length) throw new ToolError('invalid_args', '请至少填写一项')

    // 直接保存本人填写的原话，单独保留来源，不向当前对话追加消息或触发模型抽取。
    const text = lines.join('\n')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      if (this.db.prepare('SELECT 1 FROM growth_events LIMIT 1').get()
        || this.db.prepare('SELECT 1 FROM growth_jobs WHERE done = 0 AND attempts < 3 LIMIT 1').get()) {
        throw new ToolError('conflict', '已有记录或正在整理消息，请刷新档案')
      }
      const id = randomUUID()
      this.db.prepare(`INSERT INTO conversations(id, title, status, source, created_at, last_message_at)
        VALUES (?, '我的成长起点', 'closed', 'growth', ?, ?)`).run(id, now, now)
      const source = this.db.prepare(`INSERT INTO messages(conversation_id, role, content, text, created_at)
        VALUES (?, 'user', ?, ?, ?)`).run(id, JSON.stringify(text), text, now)
      this.insertEvents(Number(source.lastInsertRowid), events)
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  save(id: number, events: GrowthEvent[], life?: LifeQuestion, snapshot?: string): void {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      // 抽取期间可能已经撤回消息，或另一个进程先完成了同一条记录。
      const updated = this.db.prepare('UPDATE growth_jobs SET done = 1 WHERE message_id = ? AND done = 0').run(id)
      if (updated.changes) this.insertEvents(id, events)
      if (updated.changes && life) {
        this.db.prepare(`INSERT INTO life_questions(message_id, evidence, question, snapshot)
          SELECT ?, ?, ?, ? WHERE NOT EXISTS (SELECT 1 FROM life_excluded WHERE message_id = ?)`)
          .run(id, life.evidence, life.question, snapshot ?? null, id)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private insertEvents(id: number, events: GrowthEvent[]): void {
    for (const event of events) {
      const row = this.db.prepare(`INSERT INTO growth_events(message_id, date, kind, content, evidence, confidence)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`).run(
        id, event.date, event.kind, event.content.trim(), event.evidence, event.confidence
      )
      if (row.changes) this.saveDetails(row.lastInsertRowid, event)
    }
  }

  private saveDetails(id: number | bigint, event: GrowthEvent): void {
    for (const skill of event.skills ?? []) {
      this.db.prepare('INSERT OR IGNORE INTO growth_skills(event_id, name, level) VALUES (?, ?, ?)')
        .run(id, skill.name.trim(), skill.level.trim())
    }
    if (event.goal) {
      this.db.prepare('INSERT INTO growth_goals(event_id, name, status) VALUES (?, ?, ?)')
        .run(id, event.goal.name.trim(), event.goal.status)
    }
  }

  revise(id: number, messageId: number, version: number, input: unknown, remove: boolean): void {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const row = this.db.prepare(`SELECT e.evidence, coalesce(r.version, 0) AS version
        FROM growth_events e LEFT JOIN growth_edits r ON r.event_id = e.id
        WHERE e.id = ? AND e.message_id = ?`).get(id, messageId)
      if (!row) throw new ToolError('not_found', '记录已不存在')
      if (version !== row.version) throw new ToolError('conflict', '记录已更改，请刷新后重试')
      this.db.prepare('INSERT OR IGNORE INTO life_excluded VALUES (?)').run(messageId)
      this.db.prepare('DELETE FROM life_questions WHERE message_id = ?').run(messageId)
      this.db.prepare('DELETE FROM life_offers WHERE source_id = ? OR turn_id = ?').run(messageId, messageId)
      if (remove) {
        this.db.prepare('DELETE FROM growth_events WHERE id = ?').run(id)
      } else {
        const event = correctedEvent(input, String(row.evidence))
        const result = this.db.prepare(`UPDATE OR IGNORE growth_events SET date = ?, kind = ?, content = ?
          WHERE id = ?`).run(event.date, event.kind, event.content.trim(), id)
        if (!result.changes) throw new ToolError('conflict', '同一消息已有相同记录')
        this.db.prepare('DELETE FROM growth_skills WHERE event_id = ?').run(id)
        this.db.prepare('DELETE FROM growth_goals WHERE event_id = ?').run(id)
        this.saveDetails(id, event)
        this.db.prepare('INSERT OR REPLACE INTO growth_edits(event_id, version) VALUES (?, ?)').run(id, version + 1)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  query({ from, to, kind, skill, goal, offset = 0 }: GrowthQuery = {}) {
    if (from !== undefined) checkDate(from)
    if (to !== undefined) checkDate(to)
    if (from && to && from > to) throw new ToolError('invalid_args', '起始日期不能晚于截止日期')
    const rows = this.db.prepare(`
      SELECT e.*, m.conversation_id, m.created_at AS recorded_at, c.source IS 'growth' AS initial,
        g.name AS goal, g.status AS goal_status, coalesce(r.version, 0) AS version
      FROM growth_events e JOIN messages m ON m.id = e.message_id
      JOIN conversations c ON c.id = m.conversation_id
      LEFT JOIN growth_edits r ON r.event_id = e.id
      LEFT JOIN growth_goals g ON g.event_id = e.id
      WHERE e.date BETWEEN ? AND ? AND (? IS NULL OR e.kind = ?)
        AND (? IS NULL OR instr(g.name, ?) > 0)
        AND (? IS NULL OR EXISTS (SELECT 1 FROM growth_skills s WHERE s.event_id = e.id AND s.name = ?))
      ORDER BY e.date DESC, e.message_id DESC, e.id DESC LIMIT 21 OFFSET ?
    `).all(from ?? '0000-01-01', to ?? '9999-12-31', kind ?? null, kind ?? null,
      goal ?? null, goal ?? null, skill ?? null, skill ?? null, offset)
    const skills = this.db.prepare('SELECT name, level FROM growth_skills WHERE event_id = ?')
    const events = rows.slice(0, 20).map(row => ({
      ...row,
      citation: `[成长#${row.id}/${row.message_id}]`,
      skills: skills.all(row.id!)
    }))
    const status = this.db.prepare(`SELECT count(*) FILTER (WHERE attempts < 3) AS pending,
      count(*) FILTER (WHERE attempts >= 3) AS failed FROM growth_jobs WHERE done = 0`).get()
    return { events, has_more: rows.length > 20, ...status }
  }
}
