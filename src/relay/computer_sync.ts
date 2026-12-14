import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const DEFAULT_COMPUTER_SYNC_PATH = path.resolve('src/data/computer-sync.json')

export interface ComputerMessage {
  id: string
  session: string
  context: string
  turn: string
  role: 'user' | 'assistant'
  content: string
  artifacts: string
  attempts: number
  attachment?: number
}

export class ComputerSync {
  constructor(private readonly file = DEFAULT_COMPUTER_SYNC_PATH) {}

  // 两个进程共享队列。事务中不等待网络或模型。
  private transaction<T>(work: (db: DatabaseSync) => T): T {
    mkdirSync(path.dirname(this.file), { recursive: true })
    const db = new DatabaseSync(this.file + '.db')
    try {
      db.exec('PRAGMA busy_timeout=3000; BEGIN IMMEDIATE')
      if (!db.prepare('PRAGMA user_version').get()?.user_version) {
        db.exec(`
          CREATE TABLE bindings(context TEXT PRIMARY KEY, session TEXT, target TEXT, generation TEXT UNIQUE);
          CREATE TABLE queue(id TEXT UNIQUE, generation TEXT, session TEXT, context TEXT, turn TEXT,
            role TEXT, content TEXT, artifacts TEXT, attempts INTEGER DEFAULT 0, due INTEGER DEFAULT 0, reason TEXT);
          CREATE TABLE receipts(id TEXT PRIMARY KEY, remote INTEGER);
          CREATE TABLE legacy(snapshot TEXT, count INTEGER);
          PRAGMA user_version=1;
        `)
        // 旧格式无法证明设备归属。保留原件和快照，等待手机再次确认绑定。
        if (existsSync(this.file)) {
          const snapshot = readFileSync(this.file, 'utf8')
          db.prepare('INSERT INTO legacy VALUES(?,?)').run(snapshot, JSON.parse(snapshot).pending?.length ?? 0)
        }
      }
      if (db.prepare('PRAGMA user_version').get()?.user_version === 1) {
        db.exec(`CREATE TABLE uploads(id TEXT PRIMARY KEY, name TEXT NOT NULL, sha256 TEXT NOT NULL,
          bytes BLOB NOT NULL, FOREIGN KEY(id) REFERENCES queue(id) ON DELETE CASCADE);
          CREATE INDEX queue_order ON queue(generation,session);
          PRAGMA user_version=2;`)
      }
      const result = work(db)
      db.exec('COMMIT')
      return result
    } finally {
      db.close()
    }
  }

  bindConversation(context: string, session: string, target: string): void {
    this.transaction(db => {
      db.prepare(`INSERT INTO bindings VALUES(?,?,?,?) ON CONFLICT(context) DO UPDATE SET
        session=excluded.session,target=excluded.target,generation=excluded.generation
        WHERE session<>excluded.session OR target<>excluded.target`).run(context, session, target, randomUUID())
    })
  }

  revoke(target: string): void {
    this.transaction(db => db.prepare('DELETE FROM bindings WHERE target=?').run(target))
  }

  generation(context: string): string | undefined {
    return this.transaction(db => db.prepare('SELECT generation FROM bindings WHERE context=?').get(context)?.generation as string | undefined)
  }

  record(context: string, generation: string, user: string, assistant: string, names: string[]): void {
    this.transaction(db => {
      const binding = db.prepare('SELECT session FROM bindings WHERE context=? AND generation=?').get(context, generation)
      if (!binding) throw new Error('绑定已变更')
      const turn = randomUUID()
      const add = db.prepare('INSERT INTO queue(id,generation,session,context,turn,role,content,artifacts) VALUES(?,?,?,?,?,?,?,?)')
      add.run(randomUUID(), generation, binding.session!, context, turn, 'user', user, '[]')
      if (assistant.trim() || names.length) {
        add.run(randomUUID(), generation, binding.session!, context, turn, 'assistant',
          assistant.trim() ? assistant : `本轮有 ${names.length} 个产物，仅在电脑上可用。`,
          JSON.stringify(names.map(name => ({ kind: 'local', name }))))
      }
    })
  }

  share(context: string, generation: string, name: string, bytes: Buffer): string {
    if (bytes.length > 16 * 1024 * 1024) throw new Error('文件超过 16 MiB')
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    return this.transaction(db => {
      const id = randomUUID()
      const added = db.prepare(`INSERT INTO queue(id,generation,session,context,turn,role,content,artifacts)
        SELECT ?,generation,session,context,?,'assistant',?,'[]' FROM bindings WHERE context=? AND generation=?`)
        .run(id, id, name, context, generation)
      if (!added.changes) throw new Error('手机绑定已变更，请重新打开会话')
      db.prepare('INSERT INTO uploads VALUES(?,?,?,?)').run(id, name, sha256, bytes)
      return id
    })
  }

  upload(id: string, target: string) {
    return this.transaction(db => {
      const row = db.prepare(`SELECT u.name,u.sha256,u.bytes FROM uploads u JOIN queue q ON u.id=q.id
        JOIN bindings b ON b.generation=q.generation WHERE u.id=? AND b.target=?`).get(id, target)
      if (!row) throw new Error('文件绑定已变更')
      return { name: String(row.name), sha256: String(row.sha256), bytes: Buffer.from(row.bytes as Uint8Array) }
    })
  }

  delivery(id: string) {
    return this.transaction(db => {
      if (db.prepare('SELECT 1 FROM receipts WHERE id=?').get(id)) return 'sent'
      const row = db.prepare(`SELECT q.reason,b.target FROM queue q LEFT JOIN bindings b USING(generation) WHERE q.id=?`).get(id)
      if (!row || !row.target) return 'detached'
      return row.reason ? 'paused' : 'pending'
    })
  }

  // 每次只取各会话队首，延迟重试或隔离的队首也会挡住同一会话的后续消息。
  ready(target: string): ComputerMessage[] {
    return this.transaction(db => db.prepare(`
      SELECT *, EXISTS(SELECT 1 FROM uploads WHERE uploads.id=queue.id) AS attachment FROM queue WHERE rowid IN (
        SELECT min(q.rowid) FROM queue q JOIN bindings b USING(generation)
        WHERE b.target=? GROUP BY q.session
      ) AND reason IS NULL AND due<=? ORDER BY rowid LIMIT 20
    `).all(target, Date.now()) as unknown as ComputerMessage[])
  }

  acknowledge(id: string, remote: number): void {
    this.transaction(db => {
      db.prepare('INSERT OR IGNORE INTO receipts VALUES(?,?)').run(id, remote)
      db.prepare('DELETE FROM uploads WHERE id=?').run(id)
      db.prepare('DELETE FROM queue WHERE id=?').run(id)
    })
  }

  failed(message: ComputerMessage, status?: number): void {
    const reason = status && [400, 403, 404, 409, 413, 422].includes(status) ? String(status) : null
    const delay = Math.min(300000, 1000 * 2 ** Math.min(message.attempts, 9)) * (1 + Math.random() / 4)
    this.transaction(db => db.prepare('UPDATE queue SET attempts=attempts+1,due=?,reason=? WHERE id=?')
      .run(Date.now() + Math.round(delay), reason, message.id))
  }

  status(): string {
    return this.transaction(db => {
      const row = db.prepare(`SELECT count(*) AS total, count(*)-count(b.generation) AS detached,
        group_concat(DISTINCT reason) AS errors FROM queue q LEFT JOIN bindings b USING(generation)`).get()!
      const legacy = db.prepare('SELECT count FROM legacy').get()?.count
      return [row.total && `待同步 ${row.total} 条`, row.detached && `绑定已失效 ${row.detached} 条`,
        row.errors && `暂停投递 HTTP ${row.errors}`, legacy && `旧消息待核对 ${legacy} 条`].filter(Boolean).join('，')
    })
  }
}
