/**
 * Linux 应用身份解析。
 *
 * Cua Driver 的工具参数使用 pid、window_id、element_token 等原生标识；DSH 的
 * 应用授权需要稳定的应用身份。本模块把这些标识映射为可授权的应用身份，并缓存
 * 窗口快照中的元素令牌，供后续点击/输入操作解析目标应用。
 *
 * @module @deepseek-ai/dsh-experimental-computer-use-cua-driver-native/linux-apps
 */

import { createHash } from 'node:crypto'
import { readFile, readlink } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CuaApplicationId } from '@deepseek-ai/dsh-cua'

/** 授权与展示使用的 Linux 应用身份。 */
export interface LinuxAppIdentity {
  /** 稳定的 64 位十六进制应用摘要。 */
  id: CuaApplicationId
  /** 应用展示名称。 */
  name: string
  /** 规范化可执行路径；无法读取时省略。 */
  executablePath?: string
  /** 图标查找路径；当前 Linux 解析器不提供图标。 */
  iconPath?: string
}

/** 解析器需要的 Cua Driver 只读调用能力。 */
export interface LinuxAppResolverOptions {
  /**
   * 调用一个只读的 Cua Driver 工具。
   * @param name 上游工具名。
   * @param args 工具参数。
   * @param signal 取消信号。
   * @returns 解析后的 MCP 结果对象。
   */
  callTool(name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown>
  /** 进程文件系统根目录，默认 `/proc`；测试可传入伪造目录。 */
  procRoot?: string
}

/** 解析结果：应用身份、窗口标识与是否指向桌面。 */
export type LinuxTargetResolution =
  | { desktop: true }
  | { desktop?: false; app: LinuxAppIdentity; windowId?: string; pid?: number }

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function structured(result: unknown): Record<string, unknown> | undefined {
  return asRecord(asRecord(result)?.structuredContent)
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function identifier(value: unknown): string | undefined {
  if (typeof value === 'string' && value.length > 0) return value
  if (typeof value === 'number' && Number.isFinite(value)) return String(value)
  return undefined
}

function positiveInteger(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isInteger(value) && value > 0) return value
  if (typeof value === 'string' && /^\d+$/u.test(value)) {
    const parsed = Number(value)
    return parsed > 0 ? parsed : undefined
  }
  return undefined
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex')
}

/**
 * 把 Cua Driver 的 pid、窗口、元素令牌解析为应用身份。
 */
export class LinuxAppResolver {
  private windowsCache: Record<string, unknown>[] | undefined
  private appsCache: Record<string, unknown>[] | undefined
  private readonly tokenApps = new Map<string, LinuxAppIdentity>()
  private readonly snapshotApps = new Map<string, LinuxAppIdentity>()
  private readonly procRoot: string

  /** @param options Cua Driver 只读调用能力与进程文件系统位置。 */
  constructor(private readonly options: LinuxAppResolverOptions) {
    this.procRoot = options.procRoot ?? '/proc'
  }

  /**
   * 解析一个进程对应的应用身份。
   * @param pid 进程号。
   * @param signal 取消信号。
   * @param nameHint 已知的应用名称（例如窗口的 app_name）。
   * @returns 应用身份；进程信息不可读时仍返回基于 pid 的稳定身份。
   */
  async resolvePid(pid: number, signal: AbortSignal, nameHint?: string): Promise<LinuxAppIdentity> {
    const executablePath = await this.executablePath(pid)
    const name = nameHint ?? await this.windowAppName(pid, signal) ?? await this.comm(pid) ?? `PID ${pid}`
    const source = executablePath === undefined ? `linux:pid:${pid}` : `linux:exe:${executablePath}`
    return {
      id: brandString<CuaApplicationId>(digest(source)),
      name,
      ...(executablePath === undefined ? {} : { executablePath }),
    }
  }

  /**
   * 解析窗口所属的应用。
   * @param windowId Cua Driver 窗口标识。
   * @param signal 取消信号。
   * @returns 应用身份与 pid；窗口不存在时返回 undefined。
   */
  async resolveWindow(windowId: string, signal: AbortSignal): Promise<{ app: LinuxAppIdentity; pid: number } | undefined> {
    let windows = await this.listWindows(signal)
    let window = windows.find(item => identifier(item.window_id) === windowId)
    if (window === undefined) {
      windows = await this.listWindows(signal, true)
      window = windows.find(item => identifier(item.window_id) === windowId)
    }
    const pid = positiveInteger(window?.pid)
    if (window === undefined || pid === undefined) return undefined
    return { app: await this.resolvePid(pid, signal, text(window.app_name)), pid }
  }

  /**
   * 解析 `launch_app` 的目标应用；URL 启动没有单一目标应用，返回 undefined。
   * @param args `launch_app` 参数。
   * @param signal 取消信号。
   * @returns 应用身份；无法识别时返回 undefined。
   */
  async resolveLaunch(args: Record<string, unknown>, signal: AbortSignal): Promise<LinuxAppIdentity | undefined> {
    const bundleId = text(args.bundle_id)
    const name = text(args.name)
    const launchPath = text(args.launch_path)
    // 只有 URL 时没有单一应用目标；带应用参数时 URLs 只是同时打开的目标，
    // 不能因此丢弃 name/bundle_id/launch_path，否则宿主应用启动会被误判为桌面操作。
    if (Array.isArray(args.urls) && args.urls.length > 0
      && bundleId === undefined && name === undefined && launchPath === undefined) return undefined
    const apps = await this.listApps(signal)
    const match = apps.find(app =>
      (bundleId !== undefined && text(app.bundle_id) === bundleId)
      || (name !== undefined && text(app.name) === name)
      || (launchPath !== undefined && text(app.launch_path) === launchPath))
    if (match !== undefined) {
      const appName = text(match.name) ?? name ?? 'Application'
      const source = text(match.bundle_id) ?? text(match.launch_path) ?? appName
      const executablePath = text(match.launch_path)
      return {
        id: brandString<CuaApplicationId>(digest(`linux:desktop:${source}`)),
        name: appName,
        ...(executablePath === undefined ? {} : { executablePath }),
      }
    }
    if (launchPath === undefined && name === undefined) return undefined
    const appName = name ?? text(basename(launchPath ?? '')) ?? 'Application'
    const source = launchPath ?? name ?? appName
    return {
      id: brandString<CuaApplicationId>(digest(`linux:desktop:${source}`)),
      name: appName,
      ...(launchPath === undefined ? {} : { executablePath: launchPath }),
    }
  }

  /**
   * 从工具参数解析目标；桌面作用域或桌面目标返回 `{ desktop: true }`。
   * @param args 工具参数。
   * @param signal 取消信号。
   * @returns 解析结果；没有可识别目标时返回 undefined。
   */
  async resolveTarget(args: Record<string, unknown>, signal: AbortSignal): Promise<LinuxTargetResolution | undefined> {
    const target = asRecord(args.target)
    if (text(args.scope) === 'desktop' || text(target?.kind) === 'desktop') return { desktop: true }
    const pid = positiveInteger(args.pid) ?? positiveInteger(target?.pid)
    const windowId = identifier(args.window_id) ?? identifier(target?.window_id)
    if (windowId !== undefined) {
      const resolved = await this.windowOrUndefined(windowId, signal)
      if (resolved !== undefined) return { app: resolved.app, pid: resolved.pid, windowId }
    }
    if (pid !== undefined) {
      return { app: await this.resolvePid(pid, signal), pid, ...(windowId === undefined ? {} : { windowId }) }
    }
    const token = text(args.element_token)
    const snapshot = text(args.snapshot_id)
    const tokenApp = token === undefined ? undefined : this.tokenApps.get(token)
    const snapshotApp = snapshot === undefined ? undefined : this.snapshotApps.get(snapshot)
    const app = tokenApp ?? snapshotApp
    if (app !== undefined) return { app, ...(windowId === undefined ? {} : { windowId }) }
    return undefined
  }

  /**
   * 记录窗口快照中的元素令牌与快照标识，供后续操作解析应用。
   * @param identity 产生快照的应用。
   * @param result Cua Driver 工具结果。
   */
  recordSnapshot(identity: LinuxAppIdentity, result: unknown): void {
    const content = structured(result)
    if (content === undefined) return
    const snapshotId = text(content.snapshot_id)
    if (snapshotId !== undefined) this.snapshotApps.set(snapshotId, identity)
    const elements = content.elements
    if (!Array.isArray(elements)) return
    for (const item of elements) {
      const token = text(asRecord(item)?.element_token)
      if (token !== undefined) this.tokenApps.set(token, identity)
    }
  }

  private async executablePath(pid: number): Promise<string | undefined> {
    try {
      const target = await readlink(join(this.procRoot, String(pid), 'exe'))
      return target.replace(/ \(deleted\)$/u, '')
    } catch {
      // 进程可能已退出或无权读取；继续尝试命令行。
    }
    try {
      const cmdline = await readFile(join(this.procRoot, String(pid), 'cmdline'), 'utf8')
      return text(cmdline.split('\0')[0])
    } catch {
      return undefined
    }
  }

  private async comm(pid: number): Promise<string | undefined> {
    try {
      return text((await readFile(join(this.procRoot, String(pid), 'comm'), 'utf8')).trim())
    } catch {
      return undefined
    }
  }

  private async windowAppName(pid: number, signal: AbortSignal): Promise<string | undefined> {
    try {
      const windows = await this.listWindows(signal)
      const window = windows.find(item => positiveInteger(item.pid) === pid)
      return text(window?.app_name)
    } catch {
      // 窗口枚举只是名称提示；失败时退回进程名，不阻断按 pid 的授权解析。
      signal.throwIfAborted()
      return undefined
    }
  }

  /** 窗口快照解析失败时返回 undefined，让调用方退回 pid 目标。 */
  private async windowOrUndefined(windowId: string, signal: AbortSignal): Promise<{ app: LinuxAppIdentity; pid: number } | undefined> {
    try {
      return await this.resolveWindow(windowId, signal)
    } catch {
      signal.throwIfAborted()
      return undefined
    }
  }

  private async listWindows(signal: AbortSignal, refresh = false): Promise<Record<string, unknown>[]> {
    if (this.windowsCache === undefined || refresh) {
      const result = await this.options.callTool('list_windows', {}, signal)
      const windows = structured(result)?.windows
      this.windowsCache = Array.isArray(windows)
        ? windows.flatMap((item) => { const record = asRecord(item); return record === undefined ? [] : [record] })
        : []
    }
    return this.windowsCache
  }

  private async listApps(signal: AbortSignal): Promise<Record<string, unknown>[]> {
    if (this.appsCache === undefined) {
      const result = await this.options.callTool('list_apps', {}, signal)
      const apps = structured(result)?.apps
      this.appsCache = Array.isArray(apps)
        ? apps.flatMap((item) => { const record = asRecord(item); return record === undefined ? [] : [record] })
        : []
    }
    return this.appsCache
  }
}
