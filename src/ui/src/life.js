const titles = { reunion: '过去的我 · AI 模拟', roundtable: '时间圆桌 · AI 模拟', branch: '两种选择 · AI 假设' }

// 只识别工具成功返回的数据，消息正文、错误文本和模型给出的调用参数都不能创建按钮。
export function lifeOffer(message) {
  if (message.kind !== 'chip' || message.tool !== 'offer_life_save' || message.step?.status !== 'ok') return null
  const data = message.step.life
  if (!data || !Object.hasOwn(titles, data.mode) || typeof data.label !== 'string' || !data.label.trim()
      || typeof data.entry_id !== 'string' || !/^[a-f0-9-]{36}$/.test(data.entry_id)) return null
  return { id: data.entry_id, label: data.label, title: titles[data.mode] }
}

// 先等本轮文字到齐，再把邀请放到对应回复下方。历史翻页也用同一规则。
export function withLifeOffers(messages) {
  const out = []
  let pending
  for (const message of messages) {
    if (message.kind === 'user' && pending) {
      out.push(pending)
      pending = undefined
    }
    if (message.kind === 'chip' && message.tool === 'offer_life_save') {
      const offer = lifeOffer(message)
      if (offer) pending = { id: message.id, kind: 'life', offer }
    } else out.push(message)
  }
  if (pending) out.push(pending)
  return out
}
