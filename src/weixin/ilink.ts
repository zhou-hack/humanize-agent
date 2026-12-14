import { randomBytes } from 'node:crypto'

const BASE = 'https://ilinkai.weixin.qq.com'
const VERSION = '3.0.0/enco-0.1.0'

export interface Account {
  token: string
  user: string
  base: string
}

interface Login {
  status: string
  bot_token?: string
  ilink_user_id?: string
  baseurl?: string
  redirect_host?: string
}

export interface Message {
  message_id?: string
  create_time_ms?: number
  from_user_id?: string
  group_id?: string
  message_type?: number
  context_token?: string
  item_list?: Array<{ type: number; text_item?: { text?: string } }>
}

interface Updates {
  msgs?: Message[]
  get_updates_buf?: string
  longpolling_timeout_ms?: number
}

export class LoginExpired extends Error {}

export function weixinOrigin(value = BASE): string {
  const url = new URL(value.includes('://') ? value : 'https://' + value)
  if (url.protocol !== 'https:' || url.port || url.username || url.password ||
      !url.hostname.endsWith('.weixin.qq.com')) throw new Error('微信返回的服务地址无效')
  return url.origin
}

/** 个人扫码绑定。登录请求与已登录的消息请求使用不同的头部和请求体。 */
export class ILinkClient {
  constructor(private readonly request = fetch) {}

  private async call<T>(
    base: string, path: string, signal: AbortSignal, timeout: number,
    body?: Record<string, unknown>, token?: string
  ): Promise<T> {
    const headers: Record<string, string> = {
      'iLink-App-Id': 'bot',
      'iLink-App-ClientVersion': String(0x030000)
    }
    if (body) {
      headers['Content-Type'] = 'application/json'
      headers.AuthorizationType = 'ilink_bot_token'
      headers['X-WECHAT-UIN'] = Buffer.from(String(randomBytes(4).readUInt32BE())).toString('base64')
    }
    if (token) {
      headers.Authorization = 'Bearer ' + token
      body = { ...body, base_info: { channel_version: VERSION, bot_agent: 'enco/0.1.0' } }
    }
    const response = await this.request(weixinOrigin(base) + '/ilink/bot/' + path, {
      headers, method: body ? 'POST' : 'GET', body: JSON.stringify(body),
      redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)])
    })
    if (response.status === 401 || response.status === 403) throw new LoginExpired()
    if (!response.ok) throw new Error('微信请求失败')
    const result = await response.json() as T & { ret?: number; errcode?: number }
    if (result.ret === -14 || result.errcode === -14) throw new LoginExpired()
    if (result.ret || result.errcode) throw new Error('微信未接受请求')
    return result
  }

  qr(signal: AbortSignal) {
    return this.call<{ qrcode: string; qrcode_img_content: string }>(
      BASE, 'get_bot_qrcode?bot_type=3', signal, 15000, { local_token_list: [] })
  }

  login(base: string, qr: string, signal: AbortSignal, code?: string) {
    const query = new URLSearchParams({ qrcode: qr })
    if (code) query.set('verify_code', code)
    return this.call<Login>(base, 'get_qrcode_status?' + query, signal, 40000)
  }

  updates(account: Account, cursor: string, timeout: number, signal: AbortSignal) {
    return this.call<Updates>(account.base, 'getupdates', signal, timeout,
      { get_updates_buf: cursor }, account.token)
  }

  send(account: Account, context: string, id: string, text: string, signal: AbortSignal) {
    return this.call(account.base, 'sendmessage', signal, 15000, {
      msg: {
        from_user_id: '', to_user_id: account.user, client_id: id,
        message_type: 2, message_state: 2, context_token: context,
        item_list: [{ type: 1, text_item: { text } }]
      }
    }, account.token)
  }
}
