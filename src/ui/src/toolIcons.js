// 工具名 → 图标。同类工具共用一个图标；mcp__* 统一用 mcp，未识别的回退到 tool_call。
const files = import.meta.glob('./assets/icons/*.svg', { query: '?raw', import: 'default', eager: true })

// 图标源文件是固定灰色、固定尺寸；这里改成跟随文字颜色，并由 CSS 控制大小。
const icons = Object.fromEntries(Object.entries(files).map(([file, raw]) => [
  file.split('/').pop().replace('.svg', ''),
  raw
    .replace(/#6B7280/g, 'currentColor')
    .replace('<svg width="50" height="50"', '<svg aria-hidden="true" focusable="false"')
]))

const ALIAS = {
  find_path: 'search_text',
  list_directory: 'folder',
  get_workspace_directory: 'folder',
  stat_path: 'folder',
  create_directory: 'folder',
  remember: 'memory',
  offer_life_save: 'memory',
  forget_memory: 'memory',
  list_memory: 'memory',
  search_memory: 'memory',
  get_conversation: 'memory',
  save_sticker: 'sticker',
  search_stickers: 'sticker',
  send_sticker: 'sticker'
}

export function iconSvg(name) {
  const key = name?.startsWith('mcp__') ? 'mcp' : (ALIAS[name] ?? name)
  return icons[key] ?? icons.tool_call
}
