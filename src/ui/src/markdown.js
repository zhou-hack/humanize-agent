import { Marked } from 'marked'
import sanitizeHtml from 'sanitize-html'

const marked = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    table({ header, rows }) {
      const labels = header.map(cell => cell.text.replace(/[*_\s]/g, ''))
      const name = labels.findIndex(label => /^(?:赛事|比赛|竞赛|大赛)(?:名称|名)?$/.test(label))
      const status = labels.findIndex(label => /^(?:现状|状态|当前状态|报名状态|报名情况|报名进度)$/.test(label))
      // 只处理有明确赛事列和状态或时间信息的表格，其他交给默认渲染器。
      if (name < 0 || !rows.length || rows.some(row => !row[name].text.trim())) return false
      if (status < 0 && !labels.some(label => /时间|日期|截止|赛程|赛期/.test(label))) return false

      const inline = cell => this.parser.parseInline(cell.tokens)
      const cards = rows.map(row => {
        const badge = status >= 0 && row[status].text.trim()
          ? `<span class="event-status">${inline(row[status])}</span>` : ''
        const fields = row.map((cell, i) => {
          if (i === name || i === status || !cell.text.trim()) return ''
          // 旧回复常把多个阶段写在同一格，只在普通文本中分行，保留链接和代码。
          const value = /时间|日期|赛程/.test(labels[i])
            ? cell.tokens.map(token => {
                const html = this.parser.parseInline([token])
                return token.type === 'text' ? html.replace(/；\s*(?=\S)/g, '；<br>') : html
              }).join('')
            : inline(cell)
          return `<dt>${inline(header[i])}</dt><dd>${value}</dd>`
        }).join('')
        return `<article><header><h4>${inline(row[name])}</h4>${badge}</header>${fields ? `<dl>${fields}</dl>` : ''}</article>`
      })
      return `<section class="event-cards">${cards.join('')}</section>\n`
    }
  }
})

export function renderMarkdown(text) {
  const html = marked.parse(String(text ?? ''), { async: false })
  return sanitizeHtml(html, {
    allowedTags: sanitizeHtml.defaults.allowedTags.concat([
      'img', 'h1', 'h2', 'h3', 'h4', 'hr',
      'table', 'thead', 'tbody', 'tr', 'th', 'td'
    ]),
    allowedClasses: { section: ['event-cards'], span: ['event-status'] },
    allowedAttributes: {
      a: ['href', 'name', 'target', 'rel'],
      img: ['src', 'alt', 'title'],
      code: ['class']
    },
    transformTags: {
      a(tagName, { href, name }) {
        const attribs = {}
        if (name) attribs.name = name
        const url = href?.trim()
        if (url) {
          attribs.href = url
          const scheme = url.match(/^[a-z][\w+.-]*:/i)?.[0].toLowerCase()
          if (!url.startsWith('#') && (!scheme || scheme === 'http:' || scheme === 'https:')) {
            attribs.target = '_blank'
            attribs.rel = 'noopener noreferrer'
          }
        }
        return { tagName, attribs }
      }
    },
    allowedSchemes: ['http', 'https', 'mailto'],
    allowedSchemesByTag: { img: ['http', 'https'] },
    allowProtocolRelative: false
  })
}
