/** 可供调用方按代码分流的 Cua Driver SDK 失败。 */

import { HarnessError } from '@deepseek-ai/dsh-error'

/**
 * 全部 {@link CuaDriverError} 代码：
 * - `CUA_DRIVER_FAILED`——原生 SDK 拒绝了工具调用，消息保留 SDK 原文；重试前应检查最新桌面状态。
 * - `CUA_DRIVER_INVALID_RESULT`——原生 SDK 返回的结果不是 JSON；应报告该结果，不要原样重试。
 * - `CUA_DRIVER_TARGET_REQUIRED`——调用没有可解析的应用目标；先发现 pid、窗口或最新的元素令牌。
 * - `CUA_DRIVER_SYSTEM_INPUT_BLOCKED`——用户画像禁止系统鼠标和键盘输入；改用后台投递或修改设置。
 */
export const CUA_DRIVER_ERROR_CODES = [
  'CUA_DRIVER_FAILED',
  'CUA_DRIVER_INVALID_RESULT',
  'CUA_DRIVER_TARGET_REQUIRED',
  'CUA_DRIVER_SYSTEM_INPUT_BLOCKED',
] as const

/** 取自 {@link CUA_DRIVER_ERROR_CODES} 的一个代码。 */
export type CuaDriverErrorCode = typeof CUA_DRIVER_ERROR_CODES[number]

/** 携带稳定 {@link CuaDriverErrorCode} 的 Cua Driver 原生 SDK 失败；SDK 的原始错误保留在 `cause`。 */
export class CuaDriverError extends HarnessError {
  override readonly code: CuaDriverErrorCode

  /**
   * @param message 失败的 Cua Driver 工具名或 SDK 自带的消息。
   * @param code 调用方用于分流的失败类别。
   * @param options 标准的 `cause` 链。
   */
  constructor(message: string, code: CuaDriverErrorCode, options?: ErrorOptions) {
    super(message, code, options)
    this.name = 'CuaDriverError'
    this.code = code
  }
}
