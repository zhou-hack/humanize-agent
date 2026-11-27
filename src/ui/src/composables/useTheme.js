let currentTransition

export function useTheme() {
  async function toggleTheme(event) {
    const root = document.documentElement
    const dark = root.dataset.theme === 'dark'
    const applyTheme = () => { root.dataset.theme = dark ? 'light' : 'dark' }
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches

    if (!document.startViewTransition || reduced) {
      applyTheme()
      return
    }

    currentTransition?.skipTransition()
    const button = event?.currentTarget
    const rect = button?.getBoundingClientRect()
    const x = rect ? rect.left + rect.width / 2 : window.innerWidth / 2
    const y = rect ? rect.top + rect.height / 2 : window.innerHeight / 2
    const radius = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y))
    button?.querySelector('svg')?.animate(
      [{ transform: 'rotate(0deg)' }, { transform: 'rotate(150deg)' }],
      { duration: 520, easing: 'cubic-bezier(.16, 1, .3, 1)' }
    )
    const transition = document.startViewTransition(applyTheme)
    currentTransition = transition

    try {
      await transition.ready
      root.animate(
        { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`] },
        {
          duration: 520,
          easing: 'cubic-bezier(.76, 0, .24, 1)',
          pseudoElement: '::view-transition-new(root)'
        }
      )
      await transition.finished
    } catch {
      // 页面切换或重复点击导致过渡中断时，主题仍保持已切换状态。
    } finally {
      if (currentTransition === transition) currentTransition = null
    }
  }

  return { toggleTheme }
}
