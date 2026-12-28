/** Desktop 主进程的关注事件通知频道：把 Host 的 attention 消息转成系统通知与默认提示音。 */

import { Notification } from 'electron'
import { spawn } from 'node:child_process'
import type { DesktopHostChannel, DesktopHostChild } from './host-process.ts'

/** 八类提醒的开关；字段缺失或类型不符时按开启处理。 */
export interface DesktopAttentionSettings {
  readonly approval: boolean
  readonly askUser: boolean
  readonly reminder: boolean
  readonly message: boolean
  readonly jobDone: boolean
  readonly goalDone: boolean
  readonly teamDone: boolean
  readonly sessionDone: boolean
}

/** 本频道读取的文案字段；`aboutProduct` 为通知标题，其余为各类通知正文。 */
export interface AttentionMessages {
  readonly aboutProduct: string
  readonly attentionApproval: string
  readonly attentionAskUser: string
  readonly attentionReminder: string
  readonly attentionMessage: string
  readonly attentionJobDone: string
  readonly attentionGoalDone: string
  readonly attentionTeamDone: string
  readonly attentionSessionDone: string
}

/** 频道依赖：提醒开关、当前语言文案、聚焦判断与点击通知后的聚焦动作。 */
export interface AttentionChannelOptions {
  /** 每次事件触发时读取各类开关；UI 保存后无需重建频道，`undefined` 视为全部开启。 */
  readonly getAttention: () => DesktopAttentionSettings | undefined
  /** 按当前语言读取文案；每次触发时求值，语言切换后无需重建频道。 */
  readonly messages: () => AttentionMessages
  /** 点击通知后聚焦应用；实现方需读取最新的聚焦函数而非捕获旧引用。 */
  readonly focus: () => void
  /** 应用窗口当前是否聚焦；聚焦时已有屏幕提醒，不再重复弹出系统通知。 */
  readonly isFocused: () => boolean
  /** 当前运行平台；Linux 经 D-Bus 通知，其他平台使用 Electron 通知。 */
  readonly platform: NodeJS.Platform
}

type AttentionKind = 'approval' | 'ask-user' | 'reminder' | 'message'
  | 'job-done' | 'goal-done' | 'team-done' | 'session-done'

const SETTING_FIELD: Readonly<Record<AttentionKind, keyof DesktopAttentionSettings>> = {
  approval: 'approval',
  'ask-user': 'askUser',
  reminder: 'reminder',
  message: 'message',
  'job-done': 'jobDone',
  'goal-done': 'goalDone',
  'team-done': 'teamDone',
  'session-done': 'sessionDone',
}

const MESSAGE_FIELD: Readonly<Record<AttentionKind, Exclude<keyof AttentionMessages, 'aboutProduct'>>> = {
  approval: 'attentionApproval',
  'ask-user': 'attentionAskUser',
  reminder: 'attentionReminder',
  message: 'attentionMessage',
  'job-done': 'attentionJobDone',
  'goal-done': 'attentionGoalDone',
  'team-done': 'attentionTeamDone',
  'session-done': 'attentionSessionDone',
}

/** 相同类别的聚合窗口；`session-done` 可能由多个智能体同时触发，使用更长窗口。 */
function cooldownMs(kind: AttentionKind): number {
  return kind === 'session-done' ? 30_000 : 5_000
}

/** 仅接受已登记开关的 kind（映射由 SETTING_FIELD 维护，新增 kind 自动生效）。 */
function isAttentionKind(value: unknown): value is AttentionKind {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(SETTING_FIELD, value)
}

/** 使用 Electron 自带的通知通道；点击通知时聚焦应用。 */
function showElectronNotification(title: string, body: string, onClick: () => void): void {
  try {
    if (!Notification.isSupported()) return
    const notification = new Notification({ title, body, silent: false })
    notification.once('click', onClick)
    notification.show()
  } catch (_unavailable: unknown) {
    // 通知是附加提醒：Electron 通知不可用时丢弃本次展示，不影响 Host 消息分发。
    return
  }
}

/** 通过 D-Bus 直接发系统通知；玲珑容器里 Electron 的 Notification.isSupported() 误报 false，但 D-Bus 通道可用。 */
function notifyLinux(title: string, body: string, onClick: () => void): void {
  const args = ['call', '--session', '--dest', 'org.freedesktop.Notifications',
    '--object-path', '/org/freedesktop/Notifications', '--method',
    'org.freedesktop.Notifications.Notify', title, '0', 'dialog-warning',
    title, body, '[]', "{'sound-name': <'message-new-instant'>}", '5000']
  let child
  try {
    child = spawn('gdbus', args, { stdio: 'ignore', windowsHide: true })
  } catch (_gdbusUnavailable: unknown) {
    showElectronNotification(title, body, onClick)
    return
  }
  let settled = false
  const fallback = (): void => {
    if (settled) return
    settled = true
    showElectronNotification(title, body, onClick)
  }
  child.once('error', fallback)
  child.once('exit', (code) => {
    if (code === 0) {
      settled = true
      return
    }
    fallback()
  })
}

/** 每类事件在聚合窗口内至多通知一次，避免重复消息刷屏。 */
export class DesktopAttentionChannel implements DesktopHostChannel {
  readonly #cooldown = new Map<AttentionKind, ReturnType<typeof setTimeout>>()

  /** @param options - 实时开关读取、文案、聚焦判断与平台传输。 */
  constructor(private readonly options: AttentionChannelOptions) {}

  /**
   * 接管 Host 消息中的 `attention` 命名空间。
   * @param _child - 发送消息的 Host 子进程；本频道不回发消息。
   * @param _host - Host 生命周期；通知异常不上报，避免影响通信。
   * @returns 仅识别 `type: 'attention'` 的接收器；识别后返回 true，其余消息返回 false。
   */
  attach(_child: DesktopHostChild, _host: { fail(error: Error): void; stopping(): boolean }): (message: unknown) => boolean {
    return (message) => {
      if (typeof message !== 'object' || message === null || !('type' in message) || message.type !== 'attention') return false
      // 同一类型的消息全部由本频道消费；kind 非法时也不交回 isDesktopHostEvent，否则会误杀 Host。
      const kind = 'kind' in message ? message.kind : undefined
      if (!isAttentionKind(kind)) return true
      if (this.options.isFocused()) return true
      if (this.options.getAttention()?.[SETTING_FIELD[kind]] === false) return true
      if (this.#cooldown.has(kind)) return true
      this.#show(kind)
      return true
    }
  }

  /**
   * 把通知创建异常约束在本频道内，并维护该类别的聚合窗口。
   * @param kind - 已校验的事件类别。
   */
  #show(kind: AttentionKind): void {
    const timer = setTimeout(() => { this.#cooldown.delete(kind) }, cooldownMs(kind))
    this.#cooldown.set(kind, timer)
    try {
      const messages = this.options.messages()
      const title = messages.aboutProduct
      const body = messages[MESSAGE_FIELD[kind]]
      const onClick = (): void => {
        try { this.options.focus() } catch (_focusError: unknown) {
          // 聚焦失败只影响点击体验，不影响 Host 通信。
        }
      }
      if (this.options.platform === 'linux') notifyLinux(title, body, onClick)
      else showElectronNotification(title, body, onClick)
    } catch (_unavailable: unknown) {
      clearTimeout(timer)
      this.#cooldown.delete(kind)
      // 通知是附加提醒：文案读取或展示失败只丢弃本次提醒，不得影响 Host 消息分发。
    }
  }
}

/**
 * 创建关注事件频道。
 * @param options - 实时开关读取、文案、聚焦判断与平台传输。
 * @returns 可装配到 DesktopHostProcess 的频道。
 */
export function createAttentionChannel(options: AttentionChannelOptions): DesktopHostChannel {
  return new DesktopAttentionChannel(options)
}
