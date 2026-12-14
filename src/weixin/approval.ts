import { randomUUID } from 'node:crypto'
import type { CommandApprovalRequest } from '../tools/tool_calling/index.js'

/** 微信命令在电脑端单独确认，不得混用网页任务或手机转交的审批。 */
export class WeixinApproval {
  private pending?: {
    request: CommandApprovalRequest & { id: string }
    finish: (approved: boolean) => void
  }

  get current() { return this.pending?.request }

  wait(request: CommandApprovalRequest, signal?: AbortSignal) {
    if (this.pending || signal?.aborted) return false
    const id = randomUUID()
    return new Promise<boolean>(resolve => {
      const abort = () => this.decide(id, false)
      const timer = setTimeout(abort, 5 * 60_000)
      timer.unref()
      this.pending = {
        request: { ...request, id },
        finish: approved => {
          clearTimeout(timer)
          signal?.removeEventListener('abort', abort)
          this.pending = undefined
          resolve(approved && !signal?.aborted)
        }
      }
      signal?.addEventListener('abort', abort, { once: true })
    })
  }

  decide(id: string, approved: boolean) {
    if (!this.pending || this.pending.request.id !== id) return false
    this.pending.finish(approved)
    return true
  }
}
