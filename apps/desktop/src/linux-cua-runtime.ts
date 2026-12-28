/**
 * Linux 自动电脑操作的运行时开关管理器。
 *
 * 启动时立即读取 profile 的有效开关；之后监听 `cordis.patch.yml` 的变化，把
 * `ui-cua` 的启停实时映射为随包 AT-SPI 总线、toolkit-accessibility 和 Chromium
 * 渲染器可访问性的启停。没有采用启动期命令行开关，因为该开关无法在已启动的
 * Chromium 进程中撤销；运行时 API 才能让关闭立即生效。
 *
 * @module @deepseek-ai/dsh-desktop/linux-cua-runtime
 */

import { watch as watchFileSystem } from 'node:fs'
import {
  activateLinuxAccessibility,
  type LinuxAccessibilityActivation,
} from './linux-at-spi.ts'
import { linuxCuaEnabledAtStartup, readLinuxCuaEnabled } from './linux-cua-startup.ts'

/** Desktop profile 的用户 patch 文件名。 */
const PROFILE_PATCH = 'cordis.patch.yml'

/** 合并同一轮 profile 写入产生的多个文件事件的等待时间，毫秒。 */
const DEFAULT_DEBOUNCE_MS = 100

/** 运行时需要的 Electron 渲染器可访问性能力。 */
export interface LinuxCuaRendererAccessibility {
  /**
   * 设置当前 Electron 进程的 Chromium 可访问性支持。
   * @param enabled - true 暴露渲染器可访问性树，false 关闭。
   */
  setAccessibilitySupportEnabled(enabled: boolean): void
}

/** 监听 profile patch 变更并返回清理函数。 */
export type LinuxCuaProfileWatch = (profileDir: string, onChange: () => void) => () => void

/** 创建动态 AT-SPI 激活句柄的函数。 */
export type LinuxCuaAccessibilityActivator = (
  prefix: string,
  env: NodeJS.ProcessEnv,
) => Promise<LinuxAccessibilityActivation | undefined>

/** 运行时管理器的构造选项。 */
export interface LinuxCuaRuntimeOptions {
  /** Desktop profile 目录，包含用户 `cordis.patch.yml`。 */
  readonly profileDir: string
  /** 应用安装前缀，用于定位随包 AT-SPI 资产。 */
  readonly prefix: string
  /** 接收运行时可访问性开关的 Electron app。 */
  readonly app: LinuxCuaRendererAccessibility
  /** 传给 AT-SPI 子进程的环境，默认当前进程环境。 */
  readonly environment?: NodeJS.ProcessEnv
  /** profile 事件合并延迟，毫秒；默认 100。 */
  readonly debounceMs?: number
  /** profile 监听实现，默认使用 `fs.watch`。 */
  readonly watchProfile?: LinuxCuaProfileWatch
  /** AT-SPI 激活实现，默认调用随包资产。 */
  readonly startAccessibility?: LinuxCuaAccessibilityActivator
}

/** 监听 profile patch 文件变化；目录不存在或权限不足时由 fs.watch 抛出。 */
function watchProfilePatch(profileDir: string, onChange: () => void): () => void {
  const watcher = watchFileSystem(profileDir, { persistent: false }, (_event, filename) => {
    if (filename === null || filename === PROFILE_PATCH) onChange()
  })
  watcher.on('error', (error) => {
    console.warn('desktop: Linux 自动电脑操作配置监听失败', error)
  })
  return () => { watcher.close() }
}

/**
 * 管理 profile 开关到桌面可访问性资源的实时映射。
 *
 * 所有状态变更串行执行。同一轮写入触发多个文件事件时会合并刷新；配置暂时无法解析时
 * 保持最后一次已应用状态，避免写入过程造成短暂关闭或误启用。
 */
export class LinuxCuaRuntime {
  private readonly profileDir: string
  private readonly prefix: string
  private readonly app: LinuxCuaRendererAccessibility
  private readonly environment: NodeJS.ProcessEnv
  private readonly debounceMs: number
  private readonly watchProfile: LinuxCuaProfileWatch
  private readonly startAccessibility: LinuxCuaAccessibilityActivator
  private readonly readEnabled = readLinuxCuaEnabled
  private queue: Promise<void> = Promise.resolve()
  private desiredEnabled: boolean | undefined
  private appliedEnabled: boolean | undefined
  private activation: LinuxAccessibilityActivation | undefined
  private stopWatching: (() => void) | undefined
  private debounce: ReturnType<typeof setTimeout> | undefined
  private started = false
  private disposed = false

  /** @param options - profile 目录、应用前缀、Electron app 及可替换的测试依赖。 */
  constructor(options: LinuxCuaRuntimeOptions) {
    this.profileDir = options.profileDir
    this.prefix = options.prefix
    this.app = options.app
    this.environment = options.environment ?? process.env
    this.debounceMs = options.debounceMs ?? DEFAULT_DEBOUNCE_MS
    this.watchProfile = options.watchProfile ?? watchProfilePatch
    this.startAccessibility = options.startAccessibility ?? activateLinuxAccessibility
  }

  /**
   * 开始监听 profile 并应用初始开关状态。
   *
   * 先建立监听再读取状态，避免初始化期间发生的设置变更被漏掉。初始配置无法读取时
   * 与启动阶段保持相同语义，按关闭处理。
   * @returns 监听和初始状态应用完成后的 Promise。
   */
  async start(): Promise<void> {
    if (this.disposed) throw new Error('LinuxCuaRuntime cannot start after disposal')
    if (this.started) return
    this.started = true
    try {
      this.stopWatching = this.watchProfile(this.profileDir, () => { this.scheduleSync() })
    } catch (error) {
      this.started = false
      throw error
    }
    // 启动时的配置损坏由 Host 启动流程报告；这里与启动期语义一致，按关闭处理。
    await this.setEnabled(linuxCuaEnabledAtStartup(this.profileDir))
  }

  /**
   * 请求把当前开关切换为目标状态；重复请求会合并为最后一次值。
   * @param enabled - 目标有效值。
   * @returns 当前排队操作完成后的 Promise。
   */
  async setEnabled(enabled: boolean): Promise<void> {
    if (this.disposed) return
    this.desiredEnabled = enabled
    const operation = this.queue.then(async () => {
      if (this.disposed) return
      const target = this.desiredEnabled
      if (target === undefined || target === this.appliedEnabled) return
      try {
        if (target) await this.enable()
        else await this.disable()
        this.appliedEnabled = target
      } catch (error) {
        console.warn(`desktop: Linux 自动电脑操作切换到${target ? '开启' : '关闭'}失败`, error)
      }
    })
    this.queue = operation
    await operation
  }

  /**
   * 关闭监听并释放当前总线；不会在退出流程中改写用户的无障碍偏好。
   * @returns 监听已关闭且当前总线清理完成后的 Promise。
   */
  async dispose(): Promise<void> {
    if (this.disposed) return
    this.disposed = true
    if (this.debounce !== undefined) clearTimeout(this.debounce)
    this.debounce = undefined
    this.stopWatching?.()
    this.stopWatching = undefined
    await this.queue
    const activation = this.activation
    this.activation = undefined
    await activation?.dispose()
  }

  /** 开启当前运行时：启动/复用可访问性总线，再启用渲染器可访问性。 */
  private async enable(): Promise<void> {
    const activation = await this.startAccessibility(this.prefix, this.environment)
    if (activation === undefined) return
    try {
      this.app.setAccessibilitySupportEnabled(true)
      this.activation = activation
    } catch (error) {
      await activation.dispose()
      throw error
    }
  }

  /** 关闭当前运行时：先关闭渲染器可访问性，再停止本次拥有的总线并恢复全局设置。 */
  private async disable(): Promise<void> {
    try {
      this.app.setAccessibilitySupportEnabled(false)
    } finally {
      const activation = this.activation
      this.activation = undefined
      await activation?.dispose()
    }
  }

  /** 合并文件事件后在下一轮读取并应用有效开关。 */
  private scheduleSync(): void {
    if (this.disposed) return
    if (this.debounce !== undefined) clearTimeout(this.debounce)
    this.debounce = setTimeout(() => {
      this.debounce = undefined
      if (this.disposed) return
      let enabled: boolean
      try {
        enabled = this.readEnabled(this.profileDir)
      } catch (error) {
        console.warn('desktop: Linux 自动电脑操作配置暂时无法读取', error)
        return
      }
      void this.setEnabled(enabled)
    }, this.debounceMs)
    this.debounce.unref()
  }
}
