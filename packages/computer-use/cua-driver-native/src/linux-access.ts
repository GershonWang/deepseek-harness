/**
 * Linux Cua Driver 的工具级授权接入。
 *
 * Cua Driver 的工具参数直接使用 pid、window_id、element_token 等原生标识，没有共享原生
 * 提供方的应用句柄选择步骤。本模块把这些标识解析为应用身份，复用共享的
 * {@link ApplicationAccess}、{@link SystemInputControl} 与 {@link CuaAccess}，
 * 让 Linux 提供方拥有与 macOS/Windows 一致的应用授权、系统输入门槛和 `cuaAccess` 远程方法。
 *
 * @module @deepseek-ai/dsh-cua-driver-native/linux-access
 */

import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/cordis-plugin-loader'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  ApplicationAccess,
  CuaAccess,
  CuaPermissionStore,
  SystemInputControl,
  type ApplicationAccessClient,
  type CuaAppHandle,
  type CuaApplicationGrant,
  type CuaApplicationId,
  type CuaOperationSubmitEvent,
} from '@deepseek-ai/dsh-cua'
import type {} from '@deepseek-ai/dsh-computer-use'
import { ToolContextUnavailableError, type ToolExecution } from '@deepseek-ai/dsh-tools'
import { z } from 'zod'
import { CuaDriverError } from './error.ts'
import { LinuxAppResolver, type LinuxAppIdentity } from './linux-apps.ts'

/** Linux 提供方暴露的授权与系统输入配置。 */
export interface LinuxCuaAccessConfig {
  /** 覆盖用户画像中的系统输入偏好；两者都未设置时禁止系统键鼠输入。 */
  blockSystemInput?: boolean | undefined
  /** 显式请求系统键鼠输入前是否在每个存活会话询问一次。 */
  requireSystemInputApproval: boolean
  /** 应用授权与系统输入确认的等待毫秒数；`false` 表示一直等待。 */
  approvalTimeoutMs: number | false
  /** 首次启动时导入画像存储的长期应用授权。 */
  allowedApps: Array<Omit<CuaApplicationGrant, 'id'> & {
    /** 原生应用身份摘要，与共享授权类型一致，为 64 位小写十六进制字符串。 */
    id: string
  }>
  /** 原生操作与画像锁等待预算，毫秒。 */
  timeoutMs: number
}

/** Cua Driver 的只读工具调用能力，供应用身份解析与权限检查使用。 */
export type LinuxDriverToolCall = (
  name: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
) => Promise<unknown>

/** 按工具名划分的授权类别。 */
type ToolFamily = 'discovery' | 'file' | 'app' | 'desktop' | 'targeted' | 'launch'

/** 直接放行的发现、元数据与文件/配置工具。 */
const DISCOVERY_TOOLS = new Set([
  'list_apps', 'list_windows', 'check_permissions', 'health_report', 'get_config',
  'get_session', 'list_sessions', 'get_session_state', 'get_recording_state', 'get_agent_cursor_state',
  'start_session', 'end_session', 'escalate_session',
  'set_agent_cursor_enabled', 'set_agent_cursor_motion', 'set_agent_cursor_theme',
  'stop_recording', 'get_screen_size', 'get_cursor_position',
])

/** 继续交由 DSH 工具审批与沙箱约束的文件和配置工具。 */
const FILE_TOOLS = new Set(['install_ffmpeg', 'set_config'])

/** 始终需要应用授权、无法退化为桌面操作的工具。 */
const APP_TOOLS = new Set([
  'get_window_state', 'verify_state', 'zoom', 'set_value', 'invoke_menu',
  'set_window_frame', 'bring_to_front', 'kill_app',
])

/** 始终作用于桌面或系统、需要系统键鼠授权门槛的工具。 */
const DESKTOP_TOOLS = new Set([
  'get_desktop_state', 'clipboard_read', 'clipboard_write', 'move_cursor', 'parallel_mouse_drag',
  'start_recording', 'replay_trajectory', 'get_accessibility_tree',
  'browser_navigate', 'browser_click', 'browser_type', 'browser_dialog', 'browser_set_input_files',
  'browser_download', 'browser_pointer',
])

/** 目标可为应用窗口或桌面的输入/浏览器工具；带应用目标时需要应用授权。 */
const TARGETED_TOOLS = new Set([
  'click', 'double_click', 'right_click', 'drag', 'mouse_button_down', 'mouse_drag', 'mouse_button_up',
  'type_text', 'press_key', 'hotkey', 'scroll', 'page', 'get_browser_state', 'browser_prepare',
])

/** 需要应用授权或系统输入门槛的目标解析结果。 */
type ResolvedTarget = { desktop: true } | { desktop?: false; app: LinuxAppIdentity; windowId?: string }

/** 权限检查结果中本提供方使用的字段。 */
const LinuxPermissionResult = z.object({
  structuredContent: z.object({
    x11: z.boolean(),
    xsend_event: z.boolean(),
    atspi: z.boolean(),
    wayland: z.boolean(),
  }),
})

/** 上报给 `cua/operation-submit` 的方法名。 */
const OPERATION_METHODS: Readonly<Record<string, CuaOperationSubmitEvent['method']>> = {
  list_apps: 'listApps', list_windows: 'listWindows', get_window_state: 'getState', verify_state: 'getState',
  zoom: 'getState', launch_app: 'launchApp', kill_app: 'performAction', bring_to_front: 'activate',
  set_window_frame: 'show', invoke_menu: 'invoke', click: 'click', double_click: 'click', right_click: 'click',
  drag: 'drag', mouse_button_down: 'toggleMouse', mouse_drag: 'drag', mouse_button_up: 'toggleMouse',
  parallel_mouse_drag: 'drag', type_text: 'typeText', press_key: 'pressKey', hotkey: 'pressKey',
  set_value: 'setValue', scroll: 'scroll', get_accessibility_tree: 'getState', get_desktop_state: 'screenshot',
  move_cursor: 'mouseMove', page: 'getState', get_browser_state: 'getState', browser_prepare: 'getState',
  browser_navigate: 'getState', browser_click: 'click', browser_type: 'typeText', browser_dialog: 'performAction',
  browser_set_input_files: 'performAction', browser_download: 'getState', browser_pointer: 'mouseMove',
  clipboard_read: 'getState', clipboard_write: 'performAction',
}

/** 携带输入路由字段的共享方法集合。 */
const ROUTED_METHODS: ReadonlySet<string> = new Set(['mouseMove', 'toggleMouse', 'click', 'drag', 'pressKey', 'sendKeyEvent'])

/** 只读取应用状态、不执行输入的应用工具。 */
const READ_ONLY_APP_TOOLS = new Set(['get_window_state', 'verify_state', 'zoom', 'get_browser_state'])

/** 每个 Agent 一份的轻量客户端适配器；只承担句柄失效通知，不持有原生连接。 */
interface LinuxAccessClient extends ApplicationAccessClient {
  disposed: boolean
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

/** 判断工具参数是否显式指向一个应用窗口。 */
function hasAppTarget(args: Record<string, unknown>): boolean {
  const target = asRecord(args.target)
  if (args.scope === 'desktop' || target?.kind === 'desktop') return false
  return ['pid', 'window_id', 'element_token', 'snapshot_id'].some(key => args[key] !== undefined)
    || target?.pid !== undefined || target?.window_id !== undefined
}

/** 读取工具所属的授权类别；未知工具按桌面操作处理。 */
function familyOf(toolName: string): ToolFamily {
  if (DISCOVERY_TOOLS.has(toolName)) return 'discovery'
  if (FILE_TOOLS.has(toolName)) return 'file'
  if (APP_TOOLS.has(toolName)) return 'app'
  if (DESKTOP_TOOLS.has(toolName)) return 'desktop'
  if (TARGETED_TOOLS.has(toolName)) return 'targeted'
  if (toolName === 'launch_app') return 'launch'
  return 'desktop'
}

/** 目标无法解析时给出可操作的模型错误。 */
function targetRequired(toolName: string): CuaDriverError {
  return new CuaDriverError(
    `Cua Driver tool "${toolName}" needs an application target. Call list_windows or list_apps and pass pid, window_id, or a fresh element_token.`,
    'CUA_DRIVER_TARGET_REQUIRED',
  )
}

/**
 * Linux 提供方的授权执行入口。
 *
 * 把每个原生工具调用归入发现、文件、应用或桌面类别，并在调用前完成首次使用提示、
 * 应用选择、系统输入偏好检查与逐会话确认。工具调用之外，它还提供共享应用权限页面所需的
 * `cuaAccess` 远程方法。
 */
export class LinuxCuaAccess {
  private readonly policy: ApplicationAccess
  private readonly systemInput: SystemInputControl
  private readonly resolver: LinuxAppResolver
  private readonly clients = new Map<Agent, LinuxAccessClient>()
  private readonly blocked: () => boolean
  private readonly lifetime = new AbortController()

  /**
   * 创建授权层并注册共享的 `cuaAccess` 服务。
   * @param ctx 提供方上下文，需包含 agents 服务与可选的用户画像服务。
   * @param config 授权与系统输入配置。
   * @param callTool Cua Driver 原生工具调用入口，返回解析后的 MCP 结果。
   */
  constructor(private readonly ctx: Context, config: LinuxCuaAccessConfig, callTool: LinuxDriverToolCall) {
    const preference = ctx.get('cuaInputPreference')
    this.blocked = () => config.blockSystemInput ?? preference?.blocked.get() ?? true
    // 只有挂载 ui-cua 时才显示倒计时并持有等待中的确认，否则授权会无人看见地过期。
    const approvalTimeoutMs = config.approvalTimeoutMs === false || preference === undefined ? undefined : config.approvalTimeoutMs
    const store = new CuaPermissionStore(ctx,
      config.allowedApps.map(grant => ({ ...grant, id: brandString<CuaApplicationId>(grant.id) })), config.timeoutMs)
    const policy = new ApplicationAccess(ctx, { store, approvalTimeoutMs, macos: false })
    const systemInput = new SystemInputControl(ctx, config.requireSystemInputApproval, approvalTimeoutMs)
    this.policy = policy
    this.systemInput = systemInput
    this.resolver = new LinuxAppResolver({ callTool })
    const entry = config.blockSystemInput === undefined
      ? preference?.entry ?? ctx.fiber.entry
      : preference ? undefined : ctx.fiber.entry
    ctx.effect(() => () => { this.lifetime.abort() }, 'linux-cua-access.lifetime')
    if (preference !== undefined) {
      // 与共享提供方切换偏好时重建执行器一致：关闭再开启系统输入后必须重新确认。
      ctx.effect(() => preference.onChange(() => { systemInput.reset() }), 'linux-cua-access.system-input')
    }
    ctx.on('agent/disposed', ({ agent }) => { this.retire(agent) })
    new CuaAccess(ctx, policy, method => this.control(method, callTool), () => ({}), this.blocked, entry)
  }

  /**
   * 执行一次工具调用所需的授权流程，并在授权后调用原生工具。
   * @param toolName Cua Driver 上游工具名。
   * @param args 工具参数。
   * @param execution 工具运行时上下文，应用与桌面操作必须带 Agent。
   * @param signal 调用生命周期信号，已包含提供方卸载取消。
   * @param callDriver 原生工具调用入口，返回解析后的 MCP 结果。
   * @returns 原生工具结果。
   */
  async execute(
    toolName: string,
    args: Record<string, unknown>,
    execution: Readonly<ToolExecution>,
    signal: AbortSignal,
    callDriver: (args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>,
  ): Promise<unknown> {
    signal.throwIfAborted()
    const family = familyOf(toolName)
    if (family === 'discovery' || family === 'file') {
      return this.submit(toolName, args, execution.agent, undefined, undefined, signal, callDriver)
    }
    const agent = execution.agent
    if (agent === undefined) throw new ToolContextUnavailableError('dsh-cua requires an agent-owned execution')
    const attended = await this.policy.confirmFirstUse(agent, signal)
    signal.throwIfAborted()
    if (family === 'launch') {
      const identity = await this.resolver.resolveLaunch(args, signal)
      signal.throwIfAborted()
      if (identity === undefined) return this.executeDesktop(toolName, args, agent, signal, callDriver)
      return this.executeApplication(toolName, args, identity, undefined, agent, attended, signal, callDriver)
    }
    if (family === 'targeted' && !hasAppTarget(args)) {
      return this.executeDesktop(toolName, args, agent, signal, callDriver)
    }
    if (family === 'desktop') {
      return this.executeDesktop(toolName, args, agent, signal, callDriver)
    }
    const resolved = await this.resolver.resolveTarget(args, signal)
    signal.throwIfAborted()
    if (resolved === undefined) throw targetRequired(toolName)
    if ('desktop' in resolved && resolved.desktop) {
      return this.executeDesktop(toolName, args, agent, signal, callDriver)
    }
    const target = resolved as Exclude<ResolvedTarget, { desktop: true }>
    return this.executeApplication(toolName, args, target.app, target.windowId, agent, attended, signal, callDriver)
  }

  /** 执行需要系统键鼠偏好的桌面操作。 */
  private async executeDesktop(
    toolName: string, args: Record<string, unknown>, agent: Agent, signal: AbortSignal,
    callDriver: (args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>,
  ): Promise<unknown> {
    if (this.blocked()) {
      throw new CuaDriverError(
        'System mouse and keyboard input is disabled for this profile. Enable it in Computer Use settings, or use an application-directed action.',
        'CUA_DRIVER_SYSTEM_INPUT_BLOCKED',
      )
    }
    const route = this.systemInput.resolve(agent, true)
    if (route.prepare !== undefined) await route.prepare(signal)
    signal.throwIfAborted()
    return this.submit(toolName, args, agent, undefined, route.useSystemInput, signal, callDriver)
  }

  /** 执行需要应用授权的操作；前台输入额外经过系统输入门槛。 */
  private async executeApplication(
    toolName: string,
    args: Record<string, unknown>,
    identity: LinuxAppIdentity,
    windowId: string | undefined,
    agent: Agent,
    attended: boolean,
    signal: AbortSignal,
    callDriver: (args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>,
  ): Promise<unknown> {
    const foreground = args.delivery_mode === 'foreground'
    let route: { useSystemInput: boolean; prepare?: (signal: AbortSignal) => Promise<void> } | undefined
    if (foreground) {
      if (this.blocked()) {
        throw new CuaDriverError(
          'Foreground system input is disabled for this profile. Use background delivery, or enable system mouse and keyboard input in Computer Use settings.',
          'CUA_DRIVER_SYSTEM_INPUT_BLOCKED',
        )
      }
      route = this.systemInput.resolve(agent, true)
    }
    const client = this.clientFor(agent)
    const handle = brandString<CuaAppHandle>(identity.id)
    await this.policy.select(agent, client, handle, identity, signal, undefined, undefined, attended)
    signal.throwIfAborted()
    const submit = (operationSignal: AbortSignal): Promise<unknown> => this.submit(
      toolName, args, agent, { app: identity, ...(windowId === undefined ? {} : { windowId }) },
      route?.useSystemInput, operationSignal, callDriver,
      (result) => { this.resolver.recordSnapshot(identity, result) },
    )
    return READ_ONLY_APP_TOOLS.has(toolName)
      ? this.policy.readCached(client, handle, signal, submit)
      : this.policy.run(client, handle, signal, submit, route?.prepare)
  }

  /** 调用原生工具并发布 `cua/operation-submit` 事件。 */
  private async submit(
    toolName: string,
    args: Record<string, unknown>,
    agent: Agent | undefined,
    target: { app: LinuxAppIdentity; windowId?: string } | undefined,
    systemInput: boolean | undefined,
    signal: AbortSignal,
    callDriver: (args: Record<string, unknown>, signal: AbortSignal) => Promise<unknown>,
    observe?: (result: unknown) => void,
  ): Promise<unknown> {
    signal.throwIfAborted()
    const method = OPERATION_METHODS[toolName] ?? 'getCapabilities'
    const useSystemInput = systemInput === true && ROUTED_METHODS.has(method) ? true : undefined
    const finished = Promise.withResolvers<{ readonly windowId?: string }>()
    if (agent !== undefined) {
      try {
        this.ctx.emit('cua/operation-submit', {
          sessionId: agent.id,
          method,
          ...(target === undefined ? {} : { target: {
            appId: target.app.id,
            appName: target.app.name,
            ...(target.windowId === undefined ? {} : { windowId: target.windowId }),
          } }),
          ...(useSystemInput === undefined ? {} : { useSystemInput }),
          finished: finished.promise,
        })
      } catch (error) {
        this.ctx.logger.warn('cua/operation-submit listener failed: %s', error)
      }
    }
    try {
      const result = await callDriver(args, signal)
      signal.throwIfAborted()
      observe?.(result)
      return result
    } finally {
      finished.resolve({})
    }
  }

  /** 把共享权限页的原生控制方法映射到 Cua Driver 的权限检测与配置能力。 */
  private async control(method: string, callTool: LinuxDriverToolCall) {
    switch (method) {
      case 'permissionStatus':
      case 'requestPermission': {
        const parsed = LinuxPermissionResult.parse(await callTool('check_permissions', {}, this.lifetime.signal))
        const status = parsed.structuredContent
        return { platform: 'linux' as const, x11: status.x11, xsendEvent: status.xsend_event, atspi: status.atspi, wayland: status.wayland }
      }
      case 'openPermissionSettings':
        return { opened: true as const }
      case 'applicationIcons':
        return {}
      default:
        throw new CuaDriverError(`Cua Driver does not implement permission action "${method}"`, 'CUA_DRIVER_FAILED')
    }
  }

  /** 取得当前 Agent 的轻量授权客户端；授权被撤销后重新创建。 */
  private clientFor(agent: Agent): ApplicationAccessClient {
    const existing = this.clients.get(agent)
    if (existing !== undefined && !existing.disposed) return existing
    const client: LinuxAccessClient = {
      disposed: false,
      onFailed: () => () => {},
      dispose: () => { this.retire(agent); return Promise.resolve() },
      invalidate: () => { this.retire(agent) },
    }
    this.clients.set(agent, client)
    return client
  }

  /** 释放一个 Agent 的应用选择状态；会话决策本身仍保留在权限存储中。 */
  private retire(agent: Agent): void {
    const client = this.clients.get(agent)
    if (client !== undefined) client.disposed = true
    this.clients.delete(agent)
    this.policy.forget(agent)
  }
}
