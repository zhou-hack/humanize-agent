export const terms = ['大一上', '大一下', '大二上', '大二下', '大三上', '大三下', '大四上', '大四下']

// 仅在档案页展示，不写入本地记忆。
export const sample = [
  ['2022-10-09', 'interest', '从图像识别开始探索 AI', '我想做 AI 应用，刚用 Python 跑通了手写数字识别。', ['Python'], '独立开发 AI 应用', 'active'],
  ['2023-05-18', 'study', '为校内程序设计赛做准备', '用 Python 练了三个月算法，想参加校赛。', ['Python', '算法'], '参加程序设计赛', 'active'],
  ['2023-11-12', 'competition', '第一次参加程序设计赛', '校赛完成了四题，赛后和队友复盘了搜索题。', ['算法', '协作'], '参加程序设计赛', 'completed'],
  ['2024-05-23', 'project', '上线社团活动报名页', '我负责 Vue 页面，和后端同学一起联调了报名接口。', ['Vue', '协作', '接口联调']],
  ['2024-11-08', 'project', '搭建课程资料检索工具', '我用 Python 写检索接口，给 Vue 页面加了搜索框，打算找前端实习。', ['Python', 'Vue', '接口联调'], '找到前端实习', 'active'],
  ['2025-05-16', 'internship', '进入产品团队实习', '拿到了前端实习，第一周就和设计师一起改了数据看板。', ['协作', 'Vue', '可视化'], '找到前端实习', 'completed'],
  ['2025-12-10', 'project', '完成毕业设计原型', '我独立做了 AI 课程助手，Vue 前端接 Python 服务，可以返回带出处的答案。', ['Vue', 'Python', '接口联调'], '独立开发 AI 应用', 'completed'],
  ['2026-05-28', 'goal', '确定毕业后的方向', '我拿到了 AI 应用开发岗位的录用通知，准备在入职前补齐评测和可视化。', ['可视化'], '学习模型评测与可视化', 'active']
].map(([date, kind, content, evidence, names, goal, goal_status], id) => ({
  id, date, kind, content, evidence, goal, goal_status,
  skills: names.map(name => ({ name, level: kind === 'study' || kind === 'goal' ? '学习' : '实践' }))
}))
