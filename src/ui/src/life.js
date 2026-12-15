const titles = { reunion: '过去的你', roundtable: '时间圆桌 · AI 模拟', branch: '两种选择 · AI 假设' }

export function lifeIdentity({ mode, date, label }) {
  // 旧版工具结果只有带完整日期的按钮文案，新消息使用服务端核对过的日期。
  const day = /(?:^|年)(\d{1,2}月\d{1,2}日)/.exec(date || label || '')?.[1]
  const rewind = mode === 'reunion'
  return { title: rewind && day ? day + '的你' : titles[mode], rewind }
}

// 只识别工具成功返回的数据，消息正文、错误文本和模型给出的调用参数都不能创建按钮。
export function lifeOffer(message) {
  if (message.kind !== 'chip' || message.tool !== 'offer_life_save' || message.step?.status !== 'ok') return null
  const data = message.step.life
  if (!data || !Object.hasOwn(titles, data.mode) || typeof data.label !== 'string' || !data.label.trim()
      || typeof data.entry_id !== 'string' || !/^[a-f0-9-]{36}$/.test(data.entry_id)) return null
  return { id: data.entry_id, label: data.label, ...lifeIdentity(data) }
}

// 先等本轮文字到齐，再把邀请放到对应回复下方。历史翻页也用同一规则。
export function withLifeOffers(messages, activeId) {
  const out = []
  let pending
  let opening
  for (const message of messages) {
    if (message.kind === 'user') opening = undefined
    if (message.kind === 'user' && pending) {
      out.push(pending)
      pending = undefined
    }
    if (message.kind === 'chip' && message.tool === 'offer_life_save') {
      const offer = lifeOffer(message)
      if (offer && offer.id !== activeId) pending = { id: message.id, kind: 'life', offer }
      if (offer && message.step.life.opened === true) opening = offer
    } else if (opening && message.kind === 'agent') {
      out.push({ ...message, agentName: opening.title, rewind: opening.rewind })
      opening = undefined
    } else out.push(message)
  }
  if (pending) out.push(pending)
  return out
}
