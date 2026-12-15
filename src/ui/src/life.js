const titles = { reunion: '过去的你', roundtable: '时间圆桌', branch: '选择推演' }

export const lifeModes = {
  reunion: { tag: '回溯', waiting: '正在回到那一天', placeholder: '说说后来发生的事…',
    prompts: ['那时你最担心什么？', '有什么想问现在的我？'] },
  roundtable: { tag: '模拟', waiting: '正在准备圆桌', placeholder: '问问过去或毕业后的自己…',
    prompts: ['过去的我，最想坚持什么？', '毕业后的我，会怎么取舍？'] },
  branch: { tag: '假设', waiting: '正在推演两种选择', placeholder: '改变一个条件，再看看会怎样…',
    prompts: ['如果时间减半呢？', '怎么用最小的成本试一次？'] }
}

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
  return { id: data.entry_id, label: data.label, mode: data.mode, date: data.date, opened: data.opened === true, ...lifeIdentity(data) }
}

// 只拆分约定格式的完整段落。模型自由回答或文字尚未到齐时，照常渲染 Markdown。
export function lifeSections(mode, text) {
  if (!['roundtable', 'branch'].includes(mode)) return []
  const headings = [...text.matchAll(/^\*\*([^*\n]{1,60})\*\*[ \t]*\r?$/gm)]
  if (!headings.length || text.slice(0, headings[0].index).trim() || text.includes('```')) return []
  const parts = headings.map((match, i) => ({
    title: match[1], text: text.slice(match.index + match[0].length, headings[i + 1]?.index).trim()
  }))
  if (parts.some(p => !p.text)) return []
  if (mode === 'roundtable') {
    if (!parts.every(p => /^(?:\d{1,2}月\d{1,2}日的你|毕业后的你（假设）)$/.test(p.title))) return []
    return parts.map(p => ({ ...p, kind: p.title.startsWith('毕业') ? 'future' : 'past' }))
  }
  if (![2, 3].includes(parts.length) || !/^A · .+/.test(parts[0].title)
    || !/^B · .+/.test(parts[1].title) || (parts[2] && parts[2].title !== '回访')) return []
  return parts.map((p, i) => ({ ...p, kind: ['a', 'b', 'follow'][i] }))
}

// 先等本轮文字到齐，再把邀请放到对应回复下方。历史翻页也用同一规则。
export function withLifeOffers(messages, activeId) {
  const out = []
  let pending
  let opening
  let source
  for (const message of messages) {
    if (message.kind === 'user') {
      if (pending) out.push(pending)
      pending = undefined
      opening = undefined
      source = message.life
      if (source?.direct && !activeId && Object.hasOwn(titles, source.mode)) {
        const info = lifeIdentity(source)
        const label = info.rewind ? '再和' + info.title.replace(/的你$/, '的自己') + '聊聊' : '再开一次圆桌'
        pending = { id: message.id + '-replay', kind: 'life', offer: { ...source, ...info, label, opened: true } }
      }
    }
    if (message.kind === 'chip' && message.tool === 'offer_life_save') {
      const offer = lifeOffer(message)
      if (offer && source?.id === offer.id) Object.assign(offer, source)
      if (offer && !activeId) pending = { id: message.id, kind: 'life', offer }
      if (offer?.opened) opening = offer
    } else if (opening && message.kind === 'agent') {
      out.push({ ...message, agentName: opening.title, lifeMode: opening.mode })
      opening = undefined
    } else out.push(message)
  }
  if (pending) out.push(pending)
  return out
}
