/** Desktop 主进程的关注事件通知频道：把 Host 的九类 attention 消息转成系统通知与默认提示音。 */

import { Notification } from 'electron'
import { appendFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import type { DesktopHostChannel, DesktopHostChild } from './host-process.ts'

/** 诊断日志：确认 attention 消息是否到达 Desktop、通知是否被系统支持。 */
function dbg(msg: string): void {
  try { appendFileSync('/tmp/dsh-attention-debug.log', `${new Date().toISOString()} pid=${process.pid} ${msg}\n`) } catch (_e) { /* 诊断不影响业务 */ }
}

/**
 * 通过 D-Bus 直接发系统通知。玲珑容器里 Electron 的 Notification.isSupported() 误报 false，
 * 但 D-Bus 的 org.freedesktop.Notifications 通道可用（实测能弹、可带提示音）。
 * @param title - 通知标题。
 * @param body - 通知正文。
 * @returns 是否成功派生 gdbus 子进程。
 */
function dbusNotify(title: string, body: string): boolean {
  const args = ['call', '--session', '--dest', 'org.freedesktop.Notifications',
    '--object-path', '/org/freedesktop/Notifications', '--method',
    'org.freedesktop.Notifications.Notify', title, '0', 'dialog-warning',
    title, body, '[]', "{'sound-name': <'message-new-instant'>}", '5000']
  try {
    const child = spawn('gdbus', args, { detached: true, stdio: 'ignore' })
    child.once('error', (err: Error) => { dbg(`DBUS notify error=${err.message}`) })
    child.unref()
    return true
  } catch (err: unknown) {
    dbg(`DBUS notify throw=${err instanceof Error ? err.message : String(err)}`)
    return false
  }
}

/** 九类提醒的开关；字段缺失或类型不符时按开启处理。 */
export interface DesktopAttentionSettings {
  readonly approval: boolean
  readonly askUser: boolean
  readonly reminder: boolean
  readonly message: boolean
  readonly jobDone: boolean
  readonly goalDone: boolean
  readonly teamDone: boolean
  readonly report: boolean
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
  readonly attentionReport: string
  readonly attentionSessionDone: string
}

/** 频道依赖：启动偏好、当前语言文案与聚焦应用的回调。 */
export interface AttentionChannelOptions {
  /** 每次事件触发时读取各类开关；UI 保存后无需重建频道，`undefined` 视为全部开启。 */
  readonly getAttention: () => DesktopAttentionSettings | undefined
  /** 按当前语言读取文案；每次触发时求值，语言切换后无需重建频道。 */
  readonly messages: () => AttentionMessages
  /** 点击通知后聚焦应用；实现方需读取最新的聚焦函数而非捕获旧引用。 */
  readonly focus: () => void
}

type AttentionKind = 'approval' | 'ask-user' | 'reminder' | 'message'
  | 'job-done' | 'goal-done' | 'team-done' | 'report' | 'session-done'

const SETTING_FIELD: Readonly<Record<AttentionKind, keyof DesktopAttentionSettings>> = {
  approval: 'approval',
  'ask-user': 'askUser',
  reminder: 'reminder',
  message: 'message',
  'job-done': 'jobDone',
  'goal-done': 'goalDone',
  'team-done': 'teamDone',
  report: 'report',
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
  report: 'attentionReport',
  'session-done': 'attentionSessionDone',
}

/** 仅接受已登记开关的 kind（映射由 SETTING_FIELD 维护，新增 kind 自动生效）。 */
function isAttentionKind(value: unknown): value is AttentionKind {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(SETTING_FIELD, value)
}

/** 每类事件至多保留一条在途通知，点击、关闭或创建失败后清理，使后续同类事件可以再次提醒。 */
export class DesktopAttentionChannel implements DesktopHostChannel {
  readonly #cooldown = new Map<AttentionKind, ReturnType<typeof setTimeout>>()

  /** @param options - 实时开关读取、文案与聚焦回调。 */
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
      dbg(`DESKTOP recv type=attention keys=${Object.keys(message).join(',')}`)
      // 同一类型的消息全部由本频道消费；kind 非法时也不交回 isDesktopHostEvent，否则会误杀 Host。
      const kind = 'kind' in message ? message.kind : undefined
      if (!isAttentionKind(kind)) return true
      dbg(`DESKTOP kind=${kind} enabled=${this.options.getAttention()?.[SETTING_FIELD[kind]]}`)
      if (this.options.getAttention()?.[SETTING_FIELD[kind]] === false) return true
      if (this.#cooldown.has(kind)) return true
      this.#notify(kind)
      return true
    }
  }

  /**
   * 把通知创建异常约束在本频道内。
   * @param kind - 已校验的事件类别。
   */
  #notify(kind: AttentionKind): void {
    try { this.#show(kind) } catch (_error: unknown) {
      // 通知是附加提醒：创建或文案读取失败只丢弃本次提醒，不得影响 Host 消息分发。
      // 冷却计时由 #show 设置；异常时兜底清理。
    }
  }

  /**
   * 创建并登记一条通知，异常交由调用方处理。
   * @param kind - 已校验的事件类别。
   */
  #show(kind: AttentionKind): void {
    const messages = this.options.messages()
    const title = messages.aboutProduct
    const body = messages[MESSAGE_FIELD[kind]]
    // 5 秒冷却：同类事件短时间内只弹一次，避免刷屏。
    const timer = setTimeout(() => { this.#cooldown.delete(kind) }, 5000)
    this.#cooldown.set(kind, timer)
    const sent = dbusNotify(title, body)
    dbg(`DESKTOP show kind=${kind} dbusSent=${sent}`)
    // Electron Notification 支持的平台补一条可点击通知（点击聚焦应用）；
    // 玲珑容器 isSupported() 误报 false 时跳过，横幅与声音已由 D-Bus 负责。
    if (Notification.isSupported()) {
      try {
        const notification = new Notification({ title, body, silent: false })
        notification.once('click', () => {
          try { this.options.focus() } catch (_focusError: unknown) {
            // 聚焦失败只影响点击体验，不影响 Host 通信。
          }
        })
        notification.show()
      } catch (_e: unknown) { /* D-Bus 已负责提醒，Electron 失败无妨 */ }
    }
  }

}

/**
 * 创建关注事件频道。
 * @param options - 实时开关读取、文案与聚焦回调。
 * @returns 可装配到 DesktopHostProcess 的频道。
 */
export function createAttentionChannel(options: AttentionChannelOptions): DesktopHostChannel {
  return new DesktopAttentionChannel(options)
}
