/**
 * 写工具的串行锁。多个执行器（主管与成员的 Agent）共用一个实例时，
 * 所有写操作跨 Agent 全局串行；读操作不经过它，仍可并行。
 */
export class WriteLock {
  private tail: Promise<void> = Promise.resolve()
  private queueFailed = false

  /** 写队列是否已因某次写工具超时而停用。 */
  get failed(): boolean {
    return this.queueFailed
  }

  /** 标记写队列停用：此后所有写调用直接返回失败，直到换一个新的锁。 */
  markFailed(): void {
    this.queueFailed = true
  }

  /**
   * 排在已排队的写操作之后；返回的函数用于释放锁。
   * 调用方在两种情况下释放：操作结束，或操作超时被放弃（此时还要 markFailed）。
   */
  acquire(): Promise<() => void> {
    const previous = this.tail
    let release = (): void => undefined
    this.tail = new Promise<void>((resolve) => {
      release = resolve
    })
    return previous.then(() => release)
  }
}
