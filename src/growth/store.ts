import type { DatabaseSync } from 'node:sqlite'
import { ToolError } from '../tools/tool_calling/errors.js'
import { checkDate, type GrowthEvent } from './extract.js'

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
      CREATE TABLE IF NOT EXISTS growth_events (
        id INTEGER PRIMARY KEY,
        message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        date TEXT NOT NULL, kind TEXT NOT NULL, content TEXT NOT NULL,
        evidence TEXT NOT NULL, confidence REAL NOT NULL,
        UNIQUE(message_id, date, kind, content)
      );
      CREATE INDEX IF NOT EXISTS growth_dates ON growth_events(date, message_id);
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

  save(id: number, events: GrowthEvent[]): void {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      // 抽取期间可能已经撤回消息，或另一个进程先完成了同一条记录。
      const updated = this.db.prepare('UPDATE growth_jobs SET done = 1 WHERE message_id = ? AND done = 0').run(id)
      if (updated.changes) {
        for (const event of events) {
          const row = this.db.prepare(`INSERT INTO growth_events(message_id, date, kind, content, evidence, confidence)
            VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING`).run(
            id, event.date, event.kind, event.content.trim(), event.evidence, event.confidence
          )
          if (!row.changes) continue
          for (const skill of event.skills ?? []) {
            this.db.prepare('INSERT OR IGNORE INTO growth_skills(event_id, name, level) VALUES (?, ?, ?)')
              .run(row.lastInsertRowid, skill.name.trim(), skill.level.trim())
          }
          if (event.goal) {
            this.db.prepare('INSERT INTO growth_goals(event_id, name, status) VALUES (?, ?, ?)')
              .run(row.lastInsertRowid, event.goal.name.trim(), event.goal.status)
          }
        }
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
      SELECT e.*, m.conversation_id, m.created_at AS recorded_at,
        g.name AS goal, g.status AS goal_status
      FROM growth_events e JOIN messages m ON m.id = e.message_id
      LEFT JOIN growth_goals g ON g.event_id = e.id
      WHERE e.date BETWEEN ? AND ? AND (? IS NULL OR e.kind = ?)
        AND (? IS NULL OR instr(g.name, ?) > 0)
        AND (? IS NULL OR EXISTS (SELECT 1 FROM growth_skills s WHERE s.event_id = e.id AND s.name = ?))
      ORDER BY e.date DESC, e.message_id DESC, e.id DESC LIMIT 21 OFFSET ?
    `).all(from ?? '0000-01-01', to ?? '9999-12-31', kind ?? null, kind ?? null,
      goal ?? null, goal ?? null, skill ?? null, skill ?? null, offset)
    const skills = this.db.prepare('SELECT name, level FROM growth_skills WHERE event_id = ?')
    const events = rows.slice(0, 20).map(row => ({ ...row, skills: skills.all(row.id!) }))
    const status = this.db.prepare(`SELECT count(*) FILTER (WHERE attempts < 3) AS pending,
      count(*) FILTER (WHERE attempts >= 3) AS failed FROM growth_jobs WHERE done = 0`).get()
    return { events, has_more: rows.length > 20, ...status }
  }
}
