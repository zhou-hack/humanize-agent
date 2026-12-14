import { createCanvas, GlobalFonts, type SKRSContext2D } from '@napi-rs/canvas'
import type { GrowthReview } from './review.js'

const ink = '#243b33', muted = '#646860', paper = '#f9f6ed', white = '#fffefa'
const orange = '#b34a26', green = '#346451', line = '#e5e3d9'
const colors = [green, '#df7947', '#e7b755', '#80a393', '#a47560', '#687b96', '#9688a9']
const fonts = ['Microsoft YaHei', 'PingFang SC', 'Noto Sans CJK SC', 'Noto Sans SC', 'SimSun']
const font = fonts.find(name => GlobalFonts.has(name))

function pen(c: SKRSContext2D) {
  function box(x: number, y: number, w: number, h: number, color: string, radius = 0) {
    c.fillStyle = color
    c.beginPath()
    c.roundRect(x, y, w, h, radius)
    c.fill()
  }
  function dot(x: number, y: number, radius: number, color: string) {
    c.fillStyle = color
    c.beginPath()
    c.arc(x, y, radius, 0, Math.PI * 2)
    c.fill()
  }
  function text(value: string | number, x: number, y: number, size = 24, color = ink,
    bold = false, align: 'left' | 'center' | 'right' = 'left', width = 740, lines = 1) {
    c.font = (bold ? 'bold ' : '') + size + 'px "' + font + '", sans-serif'
    c.fillStyle = color
    c.textAlign = align
    c.textBaseline = 'middle'
    let row = ''
    for (const char of String(value).replace(/\s+/g, ' ')) {
      // 句末标点留在上一行，略微压缩该行，避免标点独占一行。
      if (c.measureText(row + char).width > width && !/[，。？！、；：）」』]/u.test(char)) {
        if (--lines === 0) {
          row = Array.from(row).slice(0, -2).join('') + '…'
          break
        }
        c.fillText(row, x, y, width)
        y += size + 10
        row = ''
      }
      row += char
    }
    c.fillText(row, x, y, width)
  }
  return { box, dot, text }
}

function landscape(c: SKRSContext2D, week: boolean) {
  const { box, dot } = pen(c)
  dot(620, 107, 57, week ? '#f1a568' : '#eac173')
  for (const [y, color, lift] of [[185,'#d4ddc6',70],[206,'#9bb69e',75],[228,'#568069',54]] as const) {
    c.fillStyle = color
    c.beginPath()
    c.moveTo(305, 250)
    c.bezierCurveTo(435, y, 470, y - lift, 598, y)
    c.quadraticCurveTo(710, y - lift, 780, y - lift + 6)
    c.lineTo(780, 258)
    c.lineTo(305, 258)
    c.fill()
  }
  for (const [x,y,h] of [[694,210,60],[725,214,88],[757,218,58],[504,224,44],[483,225,29]] as const) {
    box(x-2, y-h, 4, h, green)
    for (let j = 0; j < 3; j++) {
      const tip = y - h + j*h*0.19
      c.fillStyle = green
      c.beginPath()
      c.moveTo(x, tip)
      c.lineTo(x-h*0.22, tip+h*0.42)
      c.lineTo(x+h*0.22, tip+h*0.42)
      c.fill()
    }
  }
  c.strokeStyle = ink
  c.lineWidth = 3
  for (const [x,y] of [[484,84],[519,62],[542,94]] as const) {
    c.beginPath()
    c.moveTo(x-12,y-5)
    c.quadraticCurveTo(x-2,y-5,x,y+3)
    c.quadraticCurveTo(x+3,y-6,x+12,y-6)
    c.stroke()
  }
}

export async function renderReviewCard(report: GrowthReview) {
  if (!font) throw new Error('系统缺少中文字体')
  const goalHeight = report.goals.length ? 94 + report.goals.length * 54 : 0
  const height = 1620 + goalHeight
  const canvas = createCanvas(780, height)
  const ctx = canvas.getContext('2d')
  const { box, dot, text } = pen(ctx)
  const week = report.period === 'week'
  const accent = week ? orange : green
  box(0,0,780,height,paper)
  landscape(ctx, week)
  text('enco', 44, 51, 36, accent, true)
  text(week ? '一周回顾' : report.from.slice(0,4) + (report.from.endsWith('02-01') ? ' 春季学期' : ' 秋季学期'), 158, 54, 22, muted)
  text(report.title, 42, 124, 60, ink, true)
  text(report.from.replaceAll('-', '.') + '  —  ' + report.to.replaceAll('-', '.'), 46, 189, 24, ink)

  box(26,228,728,368,white,26)
  const metrics = [['成长记录',report.total], ['有记录的天数',report.days], ['本期完成目标',report.completed], ['进行中目标',report.active]] as const
  metrics.forEach(([label, value], i) => {
    const x = 117 + i*182
    if (i) box(x-91,260,2,76,line)
    text(value,x,280,45,i===0 ? accent : ink,true,'center',164)
    text(label,x,329,21,muted,false,'center')
  })
  const peak = Math.max(1, ...report.series.map(s => s.count ?? 0))
  const step = 672 / report.series.length
  for (const y of [409,467,525]) box(54,y,672,2,line)
  report.series.forEach(({ count, label },i) => {
    const x = 54 + step * (i+0.5)
    const h = count ? Math.max(5,116*count/peak) : 0
    if (h) box(x-24,525-h,48,h,count===peak ? accent : '#91af9b',Math.min(9,h/2))
    text(count ?? '–',x,500-h,23,count===null ? muted : ink,true,'center')
    text(label,x,560,22,muted,false,'center')
  })

  box(26,614,728,336,white,26)
  text('记录分布',54,658,27,ink,true)
  text('技能证据',408,658,27,ink,true)
  box(380,648,2,270,line)
  let angle = -Math.PI/2
  const groups = report.breakdown.slice(0,3)
  if (report.breakdown.length > 3) groups.push({label:'其余',count:report.breakdown.slice(3).reduce((a,b)=>a+b.count,0)})
  if (!groups.length) groups.push({label:'暂无', count:0})
  groups.forEach(({label,count},i) => {
    const end = angle + Math.PI * 2 * (report.total ? count/report.total : 1)
    ctx.beginPath()
    ctx.arc(131,803,63,angle,end)
    ctx.strokeStyle = count ? colors[i]! : line
    ctx.lineWidth = 24
    ctx.stroke()
    angle = end
    dot(232,735+46*i,8,count ? colors[i]! : line)
    text(label,250,735+46*i,22)
    text(count,356,735+46*i,22,ink,true,'right')
  })
  text(report.total,131,803,30,ink,true,'center',94)
  report.skills.forEach(({name,count},i) => {
    const y = 723 + i*78
    text(name,408,y,23,ink,false,'left',233)
    text(count+' 条',726,y,21,muted,false,'right')
    box(408,y+25,318,12,line,6)
    box(408,y+25,Math.max(12,318*count/report.skills[0]!.count),12,green,6)
  })
  if (!report.skills.length) text('本期尚无技能记录',408,752,22,muted)

  box(26,968,728,288,white,26)
  text(week ? '本周足迹' : '学期足迹',54,1011,27,ink,true)
  if (!report.highlights.length) text('本期还没有记录，可以从一次打卡开始。',54,1096,24,muted)
  report.highlights.forEach((row,i) => {
    const y = 1080 + i*96
    text(row.date.slice(5).replace('-','/'),54,y,23,accent,true)
    text(row.content,151,y,24,ink,false,'left',570,2)
  })
  if (goalHeight) {
    box(26,1274,728,goalHeight-18,white,26)
    text('目标进度',54,1315,27,ink,true)
    report.goals.forEach((goal,i) => {
      const y = 1372 + i*54
      const shade = goal.completed ? green : orange
      box(54,y-19,102,38,goal.completed ? '#e2efe4' : '#f9ebe1',16)
      text(goal.completed ? '已完成' : '进行中',105,y,21,shade,true,'center')
      text(goal.name,172,y,23,ink,false,'left',454)
      text(goal.date.slice(5).replace('-','/'),726,y,21,muted,false,'right')
    })
  }
  ctx.translate(0,goalHeight)
  box(26,1274,728,273,green,26)
  text(report.needsUpdate ? '目标回访' : '下一步',54,1318,27,'#ffe1a7',true)
  text(report.question,54,1373,25,white,false,'left',666,5)
  text(report.incomplete ? '有消息未整理，统计可能不完整' : '来自你的成长账本',42,1584,20,muted)
  text('enco  /  '+(week ? 'WEEK' : 'TERM'),738,1584,20,muted,true,'right')
  return canvas.encode('png')
}
