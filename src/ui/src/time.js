const pad = (value) => String(value).padStart(2, '0')

/** 今天只显示 HH:mm，更早的加上日期：yyyy-MM-dd HH:mm */
export function formatMessageTime(timestamp, now = new Date()) {
  if (!Number.isFinite(timestamp)) return ''
  const date = new Date(timestamp)
  const clock = `${pad(date.getHours())}:${pad(date.getMinutes())}`
  const sameDay = date.getFullYear() === now.getFullYear()
    && date.getMonth() === now.getMonth()
    && date.getDate() === now.getDate()
  if (sameDay) return clock
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${clock}`
}
