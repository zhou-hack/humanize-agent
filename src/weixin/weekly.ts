import { day, reviewText, type GrowthReview, type Period } from '../growth/review.js'
import { assertSafeMemoryText } from '../memory/core.js'

export interface ReviewProvider {
  review(period: Period, date: Date): GrowthReview
  now?: () => Date
}

export interface WeeklySettings {
  context?: string
  enabledOn?: string
  attempted?: string
  uncertain?: boolean
}

export function formatReport(report: GrowthReview) {
  const text = reviewText(report)
  assertSafeMemoryText(text)
  return text
}

export function reviewCommand(text: string, settings: WeeklySettings, provider: ReviewProvider, context: string) {
  const date = provider.now?.() ?? new Date()
  switch (text) {
    case '/成长周报': return formatReport(provider.review('week', date))
    case '/学期总结': return formatReport(provider.review('term', date))
    case '/成长周报 开启':
      settings.context = context
      settings.enabledOn ??= day(date)
      return '已开启成长周报。周日 20 点后发到本私聊，包含成长记录与目标进度。发送 /成长周报 关闭 可取消。'
    case '/成长周报 关闭':
      delete settings.context
      delete settings.enabledOn
      return '已关闭成长周报推送。'
    case '/成长周报 状态':
      if (!settings.context) return '成长周报推送已关闭。发送 /成长周报 开启 可订阅。'
      return '已开启成长周报，周日 20 点后发送。' + (settings.uncertain
        ? '上次未能确认送达，可发送 /成长周报 手动查看。' : '')
  }
}

// 在本地日历上计算周日，避免跨年及夏令时切换影响去重。
export function dueSunday(settings: WeeklySettings, now: Date) {
  const hour = now.getHours()
  const sunday = now.getDay() === 0 && hour >= 20 && hour < 22
  const catchUp = now.getDay() === 1 && hour >= 8 && hour < 20
  if (!settings.context || !settings.enabledOn || (!sunday && !catchUp)) return
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() - Number(catchUp), 20)
  const key = day(end)
  if (settings.enabledOn > key || (settings.attempted && settings.attempted >= key)) return
  return end
}
