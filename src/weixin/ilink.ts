import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import { voiceData } from './voice.js'

const uploadTypes = { image: 1, video: 2, file: 3, voice: 4 }
export type MediaKind = keyof typeof uploadTypes

const BASE = 'https://ilinkai.weixin.qq.com'
const CDN_UPLOAD = 'https://novac2c.cdn.weixin.qq.com/c2c/upload'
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

  async typingTicket(account: Account, context: string, signal: AbortSignal) {
    const config = await this.call<{ typing_ticket?: string }>(account.base, 'getconfig', signal, 3000,
      { ilink_user_id: account.user, context_token: context }, account.token)
    return config.typing_ticket
  }

  typing(account: Account, ticket: string, status: 1 | 2, signal: AbortSignal) {
    return this.call(account.base, 'sendtyping', signal, 3000,
      { ilink_user_id: account.user, typing_ticket: ticket, status }, account.token)
  }

  send(account: Account, context: string, id: string, text: string, signal: AbortSignal) {
    return this.sendItem(account, context, id, { type: 1, text_item: { text } }, signal)
  }

  async sendFile(account: Account, context: string, id: string, name: string, bytes: Buffer, signal: AbortSignal, kind: MediaKind = 'file') {
    const voice = kind === 'voice' ? await voiceData(bytes) : undefined
    if (voice) bytes = voice.bytes
    const key = randomBytes(16)
    const filekey = randomBytes(16).toString('hex')
    const cipher = createCipheriv('aes-128-ecb', key, null)
    const encrypted = Buffer.concat([cipher.update(bytes), cipher.final()])
    const upload = await this.call<{ upload_full_url?: string; upload_param?: string }>(
      account.base, 'getuploadurl', signal, 15000, {
        filekey, media_type: uploadTypes[kind], to_user_id: account.user, rawsize: bytes.length,
        rawfilemd5: createHash('md5').update(bytes).digest('hex'), filesize: encrypted.length,
        no_need_thumb: true, aeskey: key.toString('hex')
      }, account.token)
    const full = upload.upload_full_url?.trim()
    if (!full && !upload.upload_param) throw new Error('微信未返回文件上传地址')
    const url = new URL(full || CDN_UPLOAD)
    if (url.protocol !== 'https:' || url.port || url.username || url.password ||
        !url.hostname.endsWith('.weixin.qq.com')) throw new Error('微信文件上传地址无效')
    if (!full) {
      url.searchParams.set('encrypted_query_param', upload.upload_param!)
      url.searchParams.set('filekey', filekey)
    }
    const response = await this.request(url, {
      method: 'POST', headers: { 'Content-Type': 'application/octet-stream' },
      body: encrypted, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(60000)])
    })
    const download = response.headers.get('x-encrypted-param')?.trim()
    if (response.status !== 200 || !download) throw new Error('微信文件上传失败')
    const media = { encrypt_query_param: download, aes_key: Buffer.from(key.toString('hex')).toString('base64'), encrypt_type: 1 }
    const items = {
      image: { type: 2, image_item: { media, mid_size: encrypted.length } },
      voice: { type: 3, voice_item: { media, encode_type: 6, playtime: voice?.duration } },
      file: { type: 4, file_item: { media, file_name: name, len: String(bytes.length) } },
      video: { type: 5, video_item: { media, video_size: encrypted.length } }
    }
    await this.sendItem(account, context, id, items[kind], signal)
  }

  private sendItem(account: Account, context: string, id: string, item: Record<string, unknown>, signal: AbortSignal) {
    return this.call(account.base, 'sendmessage', signal, 15000, {
      msg: {
        from_user_id: '', to_user_id: account.user, client_id: id,
        message_type: 2, message_state: 2, context_token: context,
        item_list: [item]
      }
    }, account.token)
  }
}
