// 把服务端的团队运行回放（成员、轨迹、评价、频道消息）转成轨迹抽屉用的结构。

function parseJson(text) {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}

function formatOutput(value) {
  if (typeof value === 'string') return value
  return JSON.stringify(value, null, 2)
}

/** 轨迹里的工具调用与结果按顺序两两配对：结果内容被截断时不是合法 JSON，原样显示。 */
function stepEntries(agentId, steps) {
  const entries = []
  const open = []
  steps.forEach((step, index) => {
    if (step.kind === 'tool_call') {
      const entry = {
        id: `${agentId}-${index}`,
        kind: 'step',
        step: { id: `${agentId}-${index}`, name: step.name, args: parseJson(step.content) ?? step.content, status: 'ok', output: '', duration: 0 }
      }
      entries.push(entry)
      open.push(entry)
      return
    }
    const entry = open.shift()
    if (!entry) return
    const result = parseJson(step.content)
    if (result && typeof result === 'object' && 'ok' in result) {
      entry.step.status = result.ok ? 'ok' : 'err'
      entry.step.output = formatOutput(result.ok ? result.data : result.error)
    } else {
      entry.step.output = step.content
    }
  })
  return entries
}

export function reviewText(review) {
  const verdict = review.accepted ? '验收' : '驳回'
  return `${verdict} ${review.score}/5 · ${review.taskTag}${review.lesson ? `：${review.lesson}` : ''}`
}

/** 全部运行里的成员；一个会话有多次团队运行时，角色名前加运行序号以示区分。 */
export function replayAgents(runs) {
  const multiple = runs.length > 1
  return runs.flatMap((run, runIndex) => run.agents.map((agent) => {
    const timeline = stepEntries(agent.id, agent.steps)
    if (agent.review) {
      timeline.push({ id: `${agent.id}-review`, kind: 'review', text: reviewText(agent.review) })
    }
    return {
      id: agent.id,
      role: multiple ? `#${runIndex + 1} ${agent.role}` : agent.role,
      model: agent.model,
      task: agent.instructions,
      status: agent.status,
      usage: { inputTokens: agent.inputTokens, outputTokens: agent.outputTokens },
      timeline
    }
  }))
}

/** 全部运行的频道消息，私聊带标记。 */
export function replayChannel(runs) {
  return runs.flatMap((run) => run.messages)
}
