import { computed, ref } from 'vue'

export function useChatPanels(viewport) {
  const narrow = ref(viewport.matches)
  const desktopSideClosed = ref(false)
  const desktopTraceOpen = ref(false)
  const drawer = ref('')

  const sideClosed = computed({
    get: () => narrow.value ? drawer.value !== 'side' : desktopSideClosed.value,
    set(value) {
      if (narrow.value) drawer.value = value ? '' : 'side'
      else desktopSideClosed.value = value
    }
  })
  const traceOpen = computed({
    get: () => narrow.value ? drawer.value === 'trace' : desktopTraceOpen.value,
    set(value) {
      if (!narrow.value || !value) desktopTraceOpen.value = value
      if (narrow.value && value) drawer.value = 'trace'
      else if (drawer.value === 'trace') closeDrawer()
    }
  })

  function closeDrawer() {
    drawer.value = ''
  }

  function resize() {
    narrow.value = viewport.matches
    closeDrawer()
  }

  viewport.addEventListener('change', resize)
  const dispose = () => viewport.removeEventListener('change', resize)
  return { sideClosed, traceOpen, drawer, closeDrawer, dispose }
}
