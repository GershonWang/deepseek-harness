/**
 * Host 侧向 Desktop 主进程发送需要用户关注的提醒类别。
 *
 * 仅在 Desktop 启动的 Host 子进程内通过 Node IPC 通道发送；CLI、Web 与测试进程没有该通道，
 * 调用会静默跳过。消息只包含类别，不携带工具参数、标题或用户数据，Desktop 主进程据此读取
 * 已保存的通知开关与当前语言文案，再决定是否展示系统通知。
 *
 * @module @deepseek-ai/dsh-desktop-attention
 */

/** Desktop 主进程可识别的提醒类别。 */
export type DesktopAttentionKind =
  | 'approval'
  | 'ask-user'
  | 'reminder'
  | 'message'
  | 'job-done'
  | 'goal-done'
  | 'team-done'
  | 'session-done'

/** 发送 attention 消息所需的最小 Node IPC 通道。 */
export interface DesktopAttentionTransport {
  /** 与父进程之间的 IPC 通道是否可用。 */
  readonly connected: boolean
  /** 与 `process.send` 兼容的写入方法；没有通道时为 undefined。 */
  send?: ((
    message: { type: 'attention'; kind: DesktopAttentionKind },
    callback: (error: Error | null) => void,
  ) => boolean) | undefined
}

/**
 * 通知 Desktop 主进程需要用户关注。
 *
 * 通知是附加提醒：通道不存在、已关闭或写入失败都不得影响触发它的业务操作。
 * 消息只带类别，具体文案和开关由 Desktop 主进程按当前状态读取。
 * @param kind - Desktop 主进程展示的提醒类别。
 * @param transport - 发送通道；默认当前进程的 IPC 通道，测试可注入替身。
 */
export function sendDesktopAttention(
  kind: DesktopAttentionKind,
  transport: DesktopAttentionTransport = process,
): void {
  if (!transport.connected || transport.send === undefined) return
  try {
    transport.send({ type: 'attention', kind }, (_sendError) => {
      // 提醒写入失败不改变触发它的业务结果。
    })
  } catch (_channelClosed: unknown) {
    // 通道可能在检查与写入之间关闭；本次提醒直接丢弃。
  }
}
