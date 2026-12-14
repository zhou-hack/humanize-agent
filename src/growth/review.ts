import type { DatabaseSync } from 'node:sqlite'
import type { GrowthEvent } from './extract.js'

export type Period = 'week' | 'term'

interface Entry {
  id: number
  message_id: number
  conversation_id: string
  initial: number
  date: string
  kind: GrowthEvent['kind']
  content: string
  goal: string | null
  status: string | null
  skills: string
}

export function day(date: Date, offset = 0) {
  const local = new Date(date.getFullYear(), date.getMonth(), date.getDate() + offset, 12)
  return [local.getFullYear(), local.getMonth() + 1, local.getDate()].map(n => String(n).padStart(2, '0')).join('-')
}

function startOf(period: Period, date: Date) {
  if (period === 'week') return day(date, -((date.getDay() + 6) % 7))
  const month = date.getMonth() + 1
  const year = date.getFullYear()
  return month >= 2 && month <= 7 ? year + '-02-01' : (month === 1 ? year - 1 : year) + '-08-01'
}

function source(row: Entry) {
  return {
    date: row.date, content: row.content, conversationId: row.initial ? null : row.conversation_id,
    citation: `[成长#${row.id}/${row.message_id}]`
  }
}

function skills(row: Entry) {
  return JSON.parse(row.skills) as string[]
}

function focus(rows: Entry[]) {
  const counts = new Map<string, { name: string; count: number }>()
  for (const row of rows) {
    for (const name of skills(row)) {
      const key = name.toLowerCase()
      const skill = counts.get(key) ?? { name, count: 0 }
      skill.count++
      counts.set(key, skill)
    }
  }
  return [...counts.values()].sort((a,b) => b.count - a.count).slice(0, 3)
}

const categories = { study: '学习', project: '项目', competition: '竞赛', internship: '实习', interest: '兴趣', goal: '目标', other: '其他' }

function charts(rows: Entry[], period: Period, from: string, to: string) {
  const start = new Date(from + 'T12:00:00')
  const weekly = period === 'week'
  const series = Array.from({ length: weekly ? 7 : 6 }, (_, index) => {
    const date = new Date(start)
    if (!weekly) date.setMonth(date.getMonth() + index)
    const key = weekly ? day(date, index) : day(date).slice(0, 7)
    return {
      label: weekly ? '周' + '一二三四五六日'[index] : (date.getMonth() + 1) + '月',
      count: key > to ? null : rows.filter(row => row.date.startsWith(key)).length
    }
  })
  const breakdown = Object.entries(categories).map(([kind, label]) => ({
    label, count: rows.filter(row => row.kind === kind).length
  })).filter(group => group.count > 0).sort((a,b) => b.count - a.count)
  return { series, breakdown }
}

// 只把同名目标、明确提及目标或相同技能视为相关线索；没有线索时只询问进度。
function related(goal: Entry, row: Entry) {
  const name = goal.goal!.toLowerCase()
  if (row.content.toLowerCase().includes(name)) return true
  const tags = skills(goal).map(s => s.toLowerCase())
  return skills(row).some(skill => {
    const key = skill.toLowerCase()
    return tags.includes(key) || (key.length >= 2 && name.includes(key))
  })
}

export function growthReview(db: DatabaseSync, period: Period, date: Date) {
  const from = startOf(period, date)
  const to = day(date)
  const since = day(date, -13)
  // 查询全部历史目标以确定当前状态。证据只取本期和最近两周，不受时间线分页影响。
  const rows = db.prepare(`
    SELECT e.id, e.message_id, e.date, e.kind, e.content, m.conversation_id,
      c.source IS 'growth' AS initial, g.name AS goal, g.status,
      (SELECT json_group_array(s.name) FROM growth_skills s WHERE s.event_id = e.id) AS skills
    FROM growth_events e JOIN messages m ON m.id = e.message_id
    JOIN conversations c ON c.id = m.conversation_id
    LEFT JOIN growth_goals g ON g.event_id = e.id
    WHERE e.date <= ? AND (e.date >= ? OR g.event_id IS NOT NULL)
    ORDER BY e.date DESC, e.message_id DESC, e.id DESC
  `).all(to, from < since ? from : since) as unknown as Entry[]
  const current = rows.filter(row => row.date >= from)
  const actions = rows.filter(row => ['study', 'competition', 'project', 'internship'].includes(row.kind))
  const progress = actions.filter(row => row.date >= from)
  const recent = actions.filter(row => row.date >= since)
  const goals = new Map<string, Entry>()
  for (const row of rows) {
    if (row.goal && !goals.has(row.goal)) goals.set(row.goal, row)
  }
  const active = [...goals.values()].filter(row => row.status === 'active')
  const completed = [...goals.values()].filter(row => row.date >= from && row.status === 'completed')
  const stale = active.find(goal => goal.date < since && !recent.some(row => related(goal, row)))
  const target = stale ?? active[0]
  const highlights = [...new Set([...completed.slice(0, 1), ...progress])].slice(0, 2)
  if (period === 'term' && progress.length > 1) {
    highlights.splice(0, highlights.length, progress[progress.length - 1]!, progress[0]!)
  }
  if (!highlights.length && current[0]) highlights.push(current[0])
  const recentSkill = focus(recent)[0]
  const question = stale
    ? (recentSkill ? `近两周有 ${recentSkill.count} 条记录提到「${recentSkill.name}」。` : '') +
      `这段时间没找到与「${stale.goal}」明确相关的记录。你有新进展，还是想调整方向？`
    : target ? `围绕「${target.goal}」，接下来一周你想完成哪件能展示成果的小事？`
    : completed.length ? '已完成的目标里，哪项成果值得写进简历？可以补上一份作品或具体数据。'
    : progress.length ? '从这段经历中挑一项，写下做法、结果和下次想改进的地方。'
    : '最近做了什么、遇到什么困难、下一步打算做什么？'
  const state = db.prepare(`SELECT count(*) AS incomplete FROM growth_jobs WHERE done = 0`).get()
  return {
    title: period === 'week' ? '成长周报' : '学期总结', from, to, period,
    ...charts(current, period, from, to),
    goals: [...completed, ...active].slice(0, 3).map(row => ({
      ...source(row), name: row.goal!, completed: row.status === 'completed'
    })),
    total: current.length, days: new Set(current.map(row => row.date)).size,
    completed: completed.length, active: active.length, skills: focus(progress),
    highlights: highlights.map(source), question, followUp: target ? source(target) : null,
    needsUpdate: Boolean(stale), incomplete: Number(state?.incomplete)
  }
}

export type GrowthReview = ReturnType<typeof growthReview>

export function reviewText(report: GrowthReview) {
  const skills = report.skills.map(s => `${s.name}（${s.count} 条）`).join('、')
  return [
    `${report.title} · ${report.from} 至 ${report.to}`,
    `记录了 ${report.days} 天，共 ${report.total} 条。完成 ${report.completed} 个目标，仍有 ${report.active} 个进行中。`,
    skills && '技能记录：' + skills,
    ...report.highlights.map(row => `${row.date}  ${row.content} ${row.citation}`),
    report.question + (report.followUp ? ' ' + report.followUp.citation : ''),
    report.incomplete ? '还有消息未整理完成，以上仅供参考。' : ''
  ].filter(Boolean).join('\n')
}
