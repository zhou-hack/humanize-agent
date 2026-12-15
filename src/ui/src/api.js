export async function reviseGrowth(row, event) {
  const response = await fetch('/api/growth/' + row.id, {
    method: event === null ? 'DELETE' : 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message_id: row.message_id, version: row.version, event })
  })
  return expectJson(response)
}

export async function getState() {
  const response = await fetch('/api/state')
  return expectJson(response)
}

export async function getDirectories(path) {
  const response = await fetch(`/api/directories?path=${encodeURIComponent(path)}`)
  return expectJson(response)
}

export async function pickDirectory() {
  const response = await fetch('/api/pick-directory', { method: 'POST' })
  return expectJson(response)
}

export async function getHistory(cursor) {
  const params = new URLSearchParams()
  if (cursor) {
    params.set('before', String(cursor.last_message_at))
    params.set('before_id', cursor.id)
  }
  const query = params.toString()
  const response = await fetch(`/api/history${query ? `?${query}` : ''}`)
  return expectJson(response)
}

export async function getHistoryMessages(id, offset = 0) {
  const params = new URLSearchParams({ offset: String(offset) })
  const response = await fetch(`/api/history/${encodeURIComponent(id)}/messages?${params}`)
  return expectJson(response)
}

export async function getHistoryTeam(id) {
  const response = await fetch(`/api/history/${encodeURIComponent(id)}/team`)
  return expectJson(response)
}

export async function getJson(path) {
  const response = await fetch(path)
  return expectJson(response)
}

export async function postJson(path, body = {}) {
  const response = await fetch(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body)
  })
  return expectJson(response)
}

export async function getLlmSettings() {
  const response = await fetch('/api/settings/llm')
  return expectJson(response)
}

export async function saveLlmSettings(settings) {
  const response = await fetch('/api/settings/llm', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(settings)
  })
  return expectJson(response)
}

export async function getSearchSettings() {
  const response = await fetch('/api/settings/search')
  return expectJson(response)
}

/** 团队设置：模型档案列表（不含 Key）、主管档案与并发上限 */
export async function getTeamSettings() {
  const response = await fetch('/api/settings/team')
  return expectJson(response)
}

export async function saveTeamSettings(settings) {
  const response = await fetch('/api/settings/team', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(settings)
  })
  return expectJson(response)
}

export async function saveSearchSettings(settings) {
  const response = await fetch('/api/settings/search', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(settings)
  })
  return expectJson(response)
}

/** 手机转交：桥接的当前状态（是否开启、是否已配对、配对码与二维码） */
export async function getRelay() {
  const response = await fetch('/api/relay')
  return expectJson(response)
}

export async function getRelaySettings() {
  const response = await fetch('/api/relay/settings')
  return expectJson(response)
}

export async function saveRelaySettings(settings) {
  const response = await fetch('/api/relay/settings', {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(settings)
  })
  return expectJson(response)
}

/** 开启、关闭桥接，或解除绑定 */
export async function relayAction(action) {
  const response = await fetch(`/api/relay/${action}`, { method: 'POST' })
  return expectJson(response)
}

export async function renameHistory(id, title) {
  const response = await fetch(`/api/history/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ title })
  })
  return expectJson(response)
}

export async function deleteHistory(id) {
  const response = await fetch(`/api/history/${encodeURIComponent(id)}`, { method: 'DELETE' })
  return expectJson(response)
}

export async function setHistoryArchived(id, archived) {
  const response = await fetch(`/api/history/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ archived })
  })
  return expectJson(response)
}

export async function streamAgentRun(text, { signal, effort, rewind, conversationId, life, onEvent }) {
  const response = await fetch('/api/runs', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text,
      ...(life ? { life } : {}),
      ...(conversationId ? { expected_conversation_id: conversationId } : {}),
      ...(effort ? { effort } : {}),
      ...(rewind !== undefined ? { rewind_user_index: rewind } : {})
    }),
    signal
  })
  await readEventStream(response, onEvent)
}

/** 刷新后重新接上正在执行的任务：先回放已有事件，再接实时事件 */
export async function attachAgentRun({ signal, onEvent }) {
  const response = await fetch('/api/runs/stream', { signal })
  await readEventStream(response, onEvent)
}

async function readEventStream(response, onEvent) {
  if (!response.ok) await throwResponseError(response)
  if (!response.body) throw new Error('浏览器不支持流式响应')

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''

  while (true) {
    const { done, value } = await reader.read()
    buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done })
    buffer = buffer.replace(/\r\n/g, '\n')
    let boundary = buffer.indexOf('\n\n')
    while (boundary !== -1) {
      const block = buffer.slice(0, boundary)
      buffer = buffer.slice(boundary + 2)
      dispatchBlock(block, onEvent)
      boundary = buffer.indexOf('\n\n')
    }
    if (done) break
  }
  if (buffer.trim()) dispatchBlock(buffer, onEvent)
}

async function expectJson(response) {
  if (!response.ok) await throwResponseError(response)
  return response.json()
}

async function throwResponseError(response) {
  const body = await response.json().catch(() => null)
  const error = new Error(body?.error ?? `请求失败（HTTP ${response.status}）`)
  error.status = response.status
  throw error
}

function dispatchBlock(block, onEvent) {
  let type = 'message'
  const data = []
  for (const line of block.split('\n')) {
    if (line.startsWith('event:')) type = line.slice(6).trim()
    if (line.startsWith('data:')) data.push(line.slice(5).trimStart())
  }
  if (!data.length) return
  const payload = JSON.parse(data.join('\n'))
  onEvent({ type, ...payload })
}

export async function probeLlmSettings(settings) {
  const response = await fetch('/api/settings/llm/probe', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(settings)
  })
  return expectJson(response)
}

export async function shareInfo(context, id) {
  const query = new URLSearchParams({ context })
  if (id) query.set('id', id)
  return expectJson(await fetch('/api/relay/share?' + query))
}

export async function shareFile(context, generation, file) {
  const response = await fetch('/api/relay/share?' + new URLSearchParams({ context }), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/octet-stream',
      'X-Enco-Generation': generation,
      'X-Enco-Name': encodeURIComponent(file.name)
    },
    body: file
  })
  return expectJson(response)
}
