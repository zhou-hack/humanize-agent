const STORAGE_KEY = 'humanize-theme'

function read() {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'dark' ? 'dark' : 'light'
  } catch {
    return 'light'
  }
}

// 默认暖白浅色，不跟随系统；用户切换后记住选择。
document.documentElement.dataset.theme = read()

export function useTheme() {
  function toggleTheme() {
    const root = document.documentElement
    const next = root.dataset.theme === 'dark' ? 'light' : 'dark'
    root.dataset.theme = next
    try {
      localStorage.setItem(STORAGE_KEY, next)
    } catch {
      // 存储不可用时仅对当前页面生效
    }
  }

  return { toggleTheme }
}
