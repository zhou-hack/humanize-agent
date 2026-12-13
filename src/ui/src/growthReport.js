export const kinds = { study:'学习', project:'项目', competition:'竞赛', internship:'实习', interest:'兴趣', goal:'目标', other:'经历' }
export const states = { active:'进行中', completed:'已完成', paused:'已搁置' }

function localDay(date) {
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, '0')).join('-')
}

export function periodOf(day, mode) {
  const [y, m, d] = day.split('-').map(Number)
  if (mode === 'week') {
    const monday = d - (new Date(y, m - 1, d).getDay() + 6) % 7
    const from = localDay(new Date(y, m - 1, monday))
    const to = localDay(new Date(y, m - 1, monday + 6))
    return { label: from + ' 至 ' + to, from, to }
  }
  if (mode === 'term') {
    if (m >= 2 && m <= 7) return { label: y + ' 春季学期', from: y+'-02-01', to: y+'-07-31' }
    const start = m === 1 ? y - 1 : y
    return { label: start + ' 秋季学期', from: start+'-08-01', to: (start+1)+'-01-31' }
  }
  if (mode === 'year') return { label: y + ' 年', from: y+'-01-01', to: y+'-12-31' }
  return { label: '全部时间', from: '', to: '' }
}

export function periodsFor(rows, mode, now = new Date()) {
  const periods = new Map()
  for (const day of [localDay(now), ...rows.map(row => row.date)]) {
    const period = periodOf(day, mode)
    periods.set(period.from, period)
  }
  return [...periods.values()].sort((a,b) => b.from.localeCompare(a.from))
}

export function summarize(rows) {
  const goals = new Map()
  const skills = new Map()
  const totals = new Map()
  for (const row of rows) {
    totals.set(row.kind, (totals.get(row.kind) ?? 0) + 1)
    if (row.goal && !goals.has(row.goal)) goals.set(row.goal, row.goal_status)
    for (const { name, level } of row.skills) {
      const key = name.toLowerCase()
      if (!skills.has(key)) skills.set(key, { name, level, count: 0 })
      skills.get(key).count++
    }
  }
  const ranked = [...skills.values()].sort((a,b) => b.count - a.count)
  const summary = [...totals].map(([kind, n]) => kinds[kind] + ' ' + n + ' 条').join('、')
  return { goals: [...goals], skills: ranked, summary }
}

export function reportText(title, rows) {
  const { summary, goals, skills } = summarize(rows)
  return [
    title, summary, '',
    '技能证据', ...skills.map(s => s.name + ' · ' + s.level + ' · ' + s.count + ' 条'),
    '', '目标进度', ...goals.map(([name, status]) => name + ' · ' + states[status]),
    '', '时间线',
    ...rows.flatMap(row => [
      row.date + ' · ' + kinds[row.kind] + (row.version ? ' · 已更正' : ''),
      row.content, '原话：' + row.evidence,
      row.conversation_id ? '会话 ' + row.conversation_id + ' · 消息 ' + row.message_id : '虚拟示例', ''
    ])
  ].join('\n')
}
