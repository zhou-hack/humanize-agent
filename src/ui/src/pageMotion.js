// 仅在视图标识变化时播放，保留表单、聊天草稿和滚动容器。
const motions = new WeakMap()
export const pageMotion = {
  updated(el, { value, oldValue }) {
    if (value === oldValue) return
    motions.get(el)?.cancel()
    if (value === false || !el.animate || matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const style = getComputedStyle(el)
    motions.set(el, el.animate([
      { opacity: 0.35, transform: style.getPropertyValue('--page-from').trim() || 'translateY(8px)' },
      { opacity: 1, transform: 'none' }
    ], { duration: 220, easing: style.getPropertyValue('--ease-out').trim() }))
  }
}
