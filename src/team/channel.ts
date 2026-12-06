import { randomUUID } from 'node:crypto'
import type { TeamMessage, TeamMessageKind } from '../agent/events.js'

export const LEAD_ID = 'lead'
export const LEAD_ROLE = '主管'
export const USER_ID = 'user'

/** 成员用 pass 表示这条广播与自己无关；回复不进入频道。 */
const PASS = 'pass'

/** 频道里的一个 Agent：主管或成员。 */
export interface ChannelMember {
  id: string
  role: string
  /** 轮间插入的消息；成员在下一批工具结果后（或收尾前）读取。 */
  inbox: TeamMessage[]
  /** 等待它回应的消息 id，按到达顺序。 */
  open: string[]
}

export interface ChannelInput {
  from: string
  kind: TeamMessageKind
  content: string
  /** 显式指定的接收方：'all' 或 id 列表；缺省时按 @ 规则解析。 */
  to?: 'all' | string[]
  /** 文本里 @ 到的 Agent id；仅在没有显式接收方时使用。 */
  mentions?: string[]
  /** 发送方发送时是否已接触不可信内容。 */
  tainted: boolean
  /** 成员回应的是哪条消息。 */
  replyTo?: string
  /** 只记录、不投递：接收方已经从别处拿到内容（派活、ask_lead 的答复、交付）。 */
  recordOnly?: boolean
}

export interface Delivery {
  message: TeamMessage
  /** 实际投递给哪些 Agent。 */
  recipients: string[]
  /** 是否广播（发给所有人）。 */
  broadcast: boolean
}

/**
 * 频道：消息模型与投递规则。
 * - `@` 指定：只投递给被 `@` 的成员，被 `@` 者必须处理；用户 `@` 成员的消息同时抄送主管。
 * - 不 `@`：发给所有人。主管始终处理并决定是否分派；成员可以回 `pass` 表示与自己无关（不进入频道）。
 * - 私聊：只投递给指定的接收方，其它成员看不到；主管和用户可以在界面上查看。
 * - 每条广播（或用户的 @）每个成员最多回应一次；成员的回应不会再要求别人回应。
 */
export class Channel {
  private readonly members = new Map<string, ChannelMember>()

  register(id: string, role: string): ChannelMember {
    const member: ChannelMember = { id, role, inbox: [], open: [] }
    this.members.set(id, member)
    return member
  }

  get(id: string): ChannelMember | undefined {
    return this.members.get(id)
  }

  roleOf(id: string): string {
    if (id === USER_ID) return '你'
    return this.members.get(id)?.role ?? id
  }

  /** 按成员 id 或角色名找 id；角色重名时返回 undefined。 */
  resolve(name: string): string | undefined {
    const target = name.trim().toLowerCase()
    if (!target) return undefined
    const byId = this.members.get(target)
    if (byId) return byId.id
    const matched = [...this.members.values()].filter((member) => member.role.toLowerCase() === target)
    return matched.length === 1 ? matched[0]?.id : undefined
  }

  /** 解析文本里的 @：返回被点名的成员 id（不含主管）。 */
  mentions(text: string): string[] {
    const ids: string[] = []
    for (const member of this.members.values()) {
      if (member.id === LEAD_ID) continue
      const named = [member.role, member.id].some((name) =>
        new RegExp(`@${escapeRegExp(name)}(?![\\p{L}\\p{N}_-])`, 'u').test(text)
      )
      if (named) ids.push(member.id)
    }
    return ids
  }

  deliver(input: ChannelInput, teamRunId: string): Delivery {
    const others = [...this.members.values()].filter((member) => member.id !== input.from)
    const lead = this.members.get(LEAD_ID)
    const mentioned = new Set(input.mentions ?? [])
    const byMention = input.to === undefined
    let recipients: ChannelMember[]
    let broadcast = false

    if (input.to === 'all') {
      recipients = others
      broadcast = true
    } else if (Array.isArray(input.to)) {
      const wanted = new Set(input.to)
      recipients = others.filter((member) => wanted.has(member.id))
    } else {
      const direct = others.filter((member) => mentioned.has(member.id))
      if (direct.length === 0) {
        recipients = others
        broadcast = true
      } else {
        recipients = direct
        // 用户 @ 成员的消息同时抄送主管，主管保持对全局的掌控
        if (lead && input.from !== LEAD_ID && !recipients.includes(lead)) recipients = [...recipients, lead]
      }
    }

    const message: TeamMessage = {
      id: randomUUID(),
      teamRunId,
      from: input.from,
      to: broadcast ? 'all' : recipients.map((member) => member.id),
      kind: input.kind,
      content: input.content,
      tainted: input.tainted,
      createdAt: Date.now(),
      ...(input.replyTo ? { replyTo: input.replyTo } : {}),
      // 私聊：只投递给一个接收方
      ...(input.kind === 'chat' && !broadcast && recipients.length === 1 ? { private: true } : {})
    }

    if (!input.recordOnly) {
      // 只有用户或主管的广播、以及用户 @ 到的成员需要回应；主管的收件箱由编排器维护
      const fromBoss = input.from === USER_ID || input.from === LEAD_ID
      for (const member of recipients) {
        if (member.id === LEAD_ID) continue
        member.inbox.push(message)
        const owes = fromBoss && (broadcast || (byMention && mentioned.has(member.id)))
        if (owes) member.open.push(message.id)
      }
    }
    return { message, recipients: recipients.map((member) => member.id), broadcast }
  }

  /** 成员回应发给它的广播或 @：消耗最早一条待回应的消息；没有待回应的消息时返回 null。 */
  reply(memberId: string, content: string): { replyTo: string; passed: boolean } | null {
    const member = this.members.get(memberId)
    const replyTo = member?.open.shift()
    if (!member || !replyTo) return null
    return { replyTo, passed: content.trim().toLowerCase() === PASS }
  }

  /** 消息在接收方上下文里的来源标注。 */
  label(message: TeamMessage, receiverId: string): string {
    const broadcast = message.to === 'all'
    if (message.from === USER_ID) {
      if (broadcast) return '群聊 · 用户'
      // 用户 @ 成员的消息同时抄送主管：对主管来说不是点名
      return receiverId === LEAD_ID ? '群聊 · 用户（抄送）' : '群聊 · 用户 @你'
    }
    if (message.from === LEAD_ID) return broadcast ? '群聊 · 主管' : '主管 · 消息'
    return `频道 · ${this.roleOf(message.from)}${broadcast ? '' : ' @你'}`
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
