const dateLabel = new Intl.DateTimeFormat('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' })
const weekdays = [
  ['下周想试试什么？', '挑一件想做的事，和 enco 一起定下第一步。'],
  ['这周先做哪件事？', '说说手头的安排，一起给这周排个优先级。'],
  ['最近在学什么？', '讲讲刚学到的知识，试着把它用在项目里。'],
  ['这周进展怎么样？', '说说进展和卡住的地方，一起找个突破口。'],
  ['项目做到哪一步了？', '聊聊你做的选择和遇到的问题，梳理项目思路。'],
  ['这周有什么收获？', '记下一次尝试，给以后的简历留点素材。'],
  ['周末想探索什么？', '聊聊感兴趣的比赛、项目，或一个新方向。']
]

export function homeIntro(now, visit = 0) {
  const hour = now.getHours()
  const period = hour < 5 ? ['还没睡呀？', '把没理清的想法记下来，明天再接着聊。']
    : hour < 12 ? ['早上好，先聊什么？', '从今天最想完成的一件事开始吧。']
    : hour < 18 ? ['下午好，进展如何？', '说说正在做的事，或是想找人聊聊的难题。']
    : hour < 22 ? ['今天学到了什么？', '一个新发现，或一次没成功的尝试，都值得记下来。']
    : ['今天想记住什么？', '趁还记得，写下今天的一点收获吧。']
  const [title, subtitle] = visit % 2 ? weekdays[now.getDay()] : period
  return { date: dateLabel.format(now).replace('星期', ' · 星期'), title, subtitle }
}
