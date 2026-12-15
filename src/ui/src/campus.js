const labels = new Map(Object.entries({
  course: '课程', event: '日程', todo: '待办', inbox: '收件箱', checklist: '清单',
  countdown: '倒计时', parcel: '快递', comparison: '对比', bar_chart: '图表', goal: '目标', timeline: '时间线'
}))

export function campusDay(timeZone, now = new Date()) {
  try {
    return new Intl.DateTimeFormat('sv-SE', { timeZone }).format(now)
  } catch {
    return ''
  }
}

const list = value => Array.isArray(value) ? value : []
const join = values => values.filter(Boolean).join(' · ')

function extraLines(content) {
  switch (content.type) {
    case 'checklist':
      return list(content.items).map(item => (item?.done ? '✓ ' : '○ ') + item?.label)
    case 'timeline':
      return list(content.steps).map(step => join([step?.state === 'done' ? '已完成' : step?.state === 'active' ? '进行中' : '计划中', step?.label, step?.detail]))
    case 'comparison':
      return [join(list(content.columns)), ...list(content.rows).map(row => join([row?.label, ...list(row?.values)]))]
    case 'bar_chart':
      return list(content.points).map(point => join([point?.label, String(point?.value) + (content.unit || '')]))
    case 'goal':
      return [content.current + ' / ' + content.target + (content.unit || '')]
    case 'parcel':
      return [join([content.carrier, content.pickupPoint])]
    default:
      return []
  }
}

function periodName(ref) {
  return (ref.noon ? '午' : '') + ref.number
}

export function campusRows(board, today) {
  const periods = new Map(board.periods.map((period, i) => [periodName(period?.ref || { number: i + 1 }), period]))
  const weekday = new Date(today + 'T00:00:00Z').getUTCDay() || 7
  return board.cards.map(card => {
    const c = card.content || {}
    const kind = c.type || (card.date ? 'todo' : 'inbox')
    const date = c.date || card.date
    const weekly = kind === 'course' && !date
    // 将每周课程排到下一次上课的日期，单次调课只按指定日期展示。
    let next = date
    if (weekly && today && Number.isInteger(c.weekday) && c.weekday >= 1 && c.weekday <= 7) {
      const day = new Date(today + 'T00:00:00Z')
      day.setUTCDate(day.getUTCDate() + (c.weekday - weekday + 7) % 7)
      next = day.toISOString().slice(0, 10)
    }
    const first = c.periodSpan?.first
    const last = c.periodSpan?.last || first
    const from = first && periodName(first)
    const to = last && periodName(last)
    const span = from && '第' + (from === to ? from : from + '–' + to) + '节'
    const start = c.start || periods.get(from)?.start || card.time
    const end = c.end || periods.get(to)?.end || c.endTime
    const time = [start, end].filter(Boolean).join('–')
    const when = weekly ? '每周' + (' 一二三四五六日'[c.weekday] || '') : date
    const meta = join([when, time, span, c.room || c.location])
    const lines = [card.detail, ...extraLines(c), card.document?.summary,
      ...list(card.document?.sections).map(section => join([section?.title, section?.text]))].filter(Boolean)
    const label = labels.get(kind) || '卡片'
    const search = join([label, card.title, meta, ...lines]).toLowerCase()
    return { id: card.id, title: card.title, kind, label, next, meta, lines, search,
      completed: !!card.completed, sort: (next || '9999') + ' ' + (start || '24:00') }
  }).sort((a, b) => Number(a.completed) - Number(b.completed) || a.sort.localeCompare(b.sort))
}

export function filterCampus(rows, tab, today, keyword) {
  const term = keyword.trim().toLowerCase()
  const tomorrow = today && new Date(Date.parse(today + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10)
  return rows.filter(row => {
    if (term && !row.search.includes(term)) return false
    if (tab === 'today') return !!today && row.next === today
    if (tab === 'tomorrow') return !!tomorrow && row.next === tomorrow
    if (tab === 'courses') return row.kind === 'course'
    if (tab === 'tasks') return ['todo', 'checklist'].includes(row.kind)
    return true
  })
}
