// 功能页首条消息的内部触发提示，页面和历史记录里只展示用户原话。
export const EVENT_CURATION_PROMPT = '我要策划一场校园活动。请使用 read_skill 工具读取 campus-event-curation，并严格按照该 Skill 的流程继续。不要向用户说明 Skill 已读取、已掌握或不重复调用等内部状态。以下是我的回答：'

export const CET_COACH_PROMPT = '我要准备大学英语四六级考试。请使用 read_skill 工具读取 cet-sprint-coach，并严格按照该 Skill 继续。read_skill 返回的 root 就是 Skill 安装根目录，需要本地引擎时直接运行其中的 scripts/cet.py，不要搜索其他安装位置。直接以 enco 的身份回应，自称“enco”或“我”，不要自称教练，也不要使用“青岸计划”“零一玩家”等名称；不要提及 Skill 读取、安装路径、权限或内部模式。若无法保存本地档案，只说“本次训练记录暂不保存”，不要声称已手工写入档案。以下是我的回答：'

// 切换权限后，首条提问前面会被 CLI 自动加上一段状态通知
const NOTICE = /^CLI 运行状态通知：[^\n]*\n\s*/
const TRIGGER = /^(?:我要策划一场校园活动|我要准备大学英语四六级考试)。请(?:立即)?使用 read_skill[\s\S]*?以下是我的回答：/

// 最早版本的活动策展入口会单独发出这一句，不带用户原话
const LEGACY_TRIGGER = /^我要策划一场校园活动。请立即使用 read_skill 工具读取 campus-event-curation，并严格按照该 Skill 的流程从第一步开始。$/

export function stripSkillPrompt(text) {
  const withoutNotice = text.replace(NOTICE, '')
  return LEGACY_TRIGGER.test(withoutNotice) ? '' : withoutNotice.replace(TRIGGER, '')
}
