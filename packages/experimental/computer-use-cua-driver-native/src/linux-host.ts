/**
 * 玲珑宿主应用桥。
 *
 * Cua Driver 的 Linux 应用发现和启动都在 DSH 进程所在的沙箱命名空间执行，
 * 看不到宿主安装的应用。本模块复用桌面端声明的宿主逃逸通道：宿主 XDG
 * 桌面条目用于应用匹配，`systemd-run --user` 用于在宿主命名空间启动应用。
 * 没有声明通道时不会启用，`list_apps` 和 `launch_app` 保持 Cua Driver 原生行为。
 *
 * @module @deepseek-ai/dsh-experimental-computer-use-cua-driver-native/linux-host
 */

import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join, relative, sep } from 'node:path'
import type { LaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import { desktopEntryFields } from '@deepseek-ai/dsh-native-command'
import { CuaDriverError } from './error.ts'

/** 宿主逃逸通道变量；与 `packages/host/open-in-app/src/host-escape.ts` 保持一致。 */
const HOST_ROOTFS_VAR = 'DSH_HOST_ROOTFS'

/** 宿主逃逸启动能力变量；当前唯一受支持的值是 `systemd-run`。 */
const HOST_LAUNCH_VAR = 'DSH_HOST_LAUNCH'

/** 桌面端声明的宿主逃逸事实。 */
export interface LinuxHostChannel {
  /** 宿主根文件系统的只读挂载点。 */
  readonly rootfs: string
  /** 在宿主命名空间运行程序的命令。 */
  readonly launcher: 'systemd-run'
}

/** 一个可启动的宿主桌面应用。 */
export interface LinuxHostDesktopApplication {
  /** XDG 桌面文件 ID。 */
  readonly id: string
  /** 默认显示名。 */
  readonly name: string
  /** 所有 `Name` 和 `Name[locale]` 值，供模型看到的名称匹配。 */
  readonly names: readonly string[]
  /** 去掉字段码后的 `Exec` 命令，与 Cua `list_apps` 的 `launch_path` 对齐。 */
  readonly launchPath: string
  /** 原始 `Exec` 值，兼容调用方直接回传未规范化的启动路径。 */
  readonly exec: string
}

/** 宿主启动器句柄的最小接口，测试可替换实现。 */
export interface LinuxHostProcess {
  once(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): this
  once(event: 'error', listener: (error: Error) => void): this
  unref(): void
}

/** 宿主启动器进程工厂。 */
export type LinuxHostSpawn = (
  command: string,
  args: readonly string[],
  options: { readonly detached: boolean; readonly stdio: 'ignore' },
) => LinuxHostProcess

/**
 * 从宿主逃逸事实和用户启动环境读取可用于 CUA 的通道。
 * @param environment - 启动环境快照。
 * @returns 完整声明的宿主逃逸通道，缺失或不支持时返回 undefined。
 */
export function linuxHostChannelOf(environment: LaunchEnvironmentSnapshot): LinuxHostChannel | undefined {
  const rootfs = environment.getFrom(HOST_ROOTFS_VAR, ['process'])?.value
  const launcher = environment.getFrom(HOST_LAUNCH_VAR, ['process'])?.value
  if (rootfs === undefined || rootfs === '' || !rootfs.startsWith('/')) return undefined
  if (launcher !== 'systemd-run') return undefined
  return { rootfs, launcher }
}

/** 读取一个参数中的字符串值。 */
function stringArg(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

/** 读取一个参数中的字符串列表。 */
function stringList(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

/** 判断调用方是否给出了应用目标；只给 URL 时走宿主默认处理器。 */
function hasApplicationTarget(args: Record<string, unknown>): boolean {
  return stringArg(args.launch_path) !== undefined
    || stringArg(args.name) !== undefined
    || stringArg(args.bundle_id) !== undefined
}

/**
 * 去掉桌面条目 `Exec` 中的字段码，保留命令本身的其余文本。
 * @param exec - 桌面条目原始 `Exec` 值。
 * @returns 去掉字段码后的启动命令。
 */
export function stripDesktopFieldCodes(exec: string): string {
  return exec
    .replace(/%[fFuUdDnNickvm]/gu, '')
    .replace(/%%/gu, '%')
    .trim()
}

/** 取 `Exec` 的第一个程序 token，供按可执行文件 basename 匹配。 */
function execProgram(exec: string): string | undefined {
  const trimmed = exec.trim()
  if (trimmed === '') return undefined
  if (trimmed.startsWith('"')) {
    const end = trimmed.indexOf('"', 1)
    return end > 1 ? trimmed.slice(1, end) : undefined
  }
  return trimmed.split(/\s+/u)[0]
}

/** 递归列出桌面条目文件，按名称排序以保证数据目录内的匹配顺序稳定。 */
async function desktopEntryFiles(root: string, directory = root): Promise<string[]> {
  let entries
  try {
    entries = await readdir(directory, { withFileTypes: true })
  } catch {
    // 不存在的 XDG 数据目录不提供任何桌面条目。
    return []
  }
  const files: string[] = []
  for (const entry of entries.sort((left, right) => left.name.localeCompare(right.name))) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) files.push(...await desktopEntryFiles(root, path))
    else if ((entry.isFile() || entry.isSymbolicLink()) && entry.name.endsWith('.desktop')) files.push(path)
  }
  return files
}

/**
 * 从宿主 XDG 数据目录读取可启动的桌面应用。
 * @param dataDirs - 按优先级排列的 XDG 数据目录。
 * @returns 宿主应用列表；重复的桌面文件 ID 以先出现的目录为准。
 */
export async function readHostDesktopApplications(
  dataDirs: readonly string[],
): Promise<LinuxHostDesktopApplication[]> {
  const seen = new Set<string>()
  const applications: LinuxHostDesktopApplication[] = []
  for (const dataDir of dataDirs) {
    const root = join(dataDir, 'applications')
    for (const file of await desktopEntryFiles(root)) {
      const id = relative(root, file).replace(/\.desktop$/u, '').split(sep).join('-')
      if (seen.has(id)) continue
      let text: string
      try {
        text = await readFile(file, 'utf8')
      } catch {
        // 单个不可读条目不会阻止其余宿主应用被发现。
        continue
      }
      seen.add(id)
      const fields = desktopEntryFields(text)
      if (fields.Type !== undefined && fields.Type !== 'Application') continue
      if (fields.Hidden === 'true' || fields.NoDisplay === 'true') continue
      const exec = fields.Exec?.trim()
      if (exec === undefined || exec === '') continue
      const names = [...new Set(Object.entries(fields)
        .filter(([key, value]) => (key === 'Name' || key.startsWith('Name[')) && value !== '')
        .map(([, value]) => value))]
      const name = fields.Name ?? names[0]
      if (name === undefined) continue
      applications.push({
        id,
        name,
        names,
        launchPath: stripDesktopFieldCodes(exec),
        exec,
      })
    }
  }
  return applications
}

/**
 * 按 Cua Driver 的优先级解析一个宿主应用启动目标。
 * @param apps - 已读取的宿主应用。
 * @param args - Cua `launch_app` 工具参数。
 * @returns 唯一匹配的宿主应用，或 undefined 表示保留 CUA 原生处理。
 */
export function matchHostDesktopApplication(
  apps: readonly LinuxHostDesktopApplication[],
  args: Record<string, unknown>,
): LinuxHostDesktopApplication | undefined {
  const launchPath = stringArg(args.launch_path)
  if (launchPath !== undefined) {
    return apps.find(app => app.launchPath === launchPath || app.exec === launchPath)
  }
  const name = stringArg(args.name)
  if (name !== undefined) {
    const exact = apps.filter((app) => {
      const program = execProgram(app.exec)
      return app.names.includes(name) || app.id === name || (program !== undefined && basename(program) === name)
    })
    if (exact.length === 1) return exact[0]
    if (exact.length > 1) return undefined
    const needle = name.toLowerCase()
    const loose = apps.filter(app => app.names.some(candidate => candidate.toLowerCase().includes(needle)))
    return loose.length === 1 ? loose[0] : undefined
  }
  const bundleId = stringArg(args.bundle_id)
  return bundleId === undefined ? undefined : apps.find(app => app.id === bundleId)
}

/**
 * 读取宿主应用目录与用户桌面条目的优先级顺序：用户目录先于系统目录。
 * @param channel - 已声明的宿主逃逸通道。
 * @param env - DSH 进程环境。
 * @param home - 用户家目录，默认取 `HOME` 或 `homedir()`。
 * @returns 宿主 XDG 数据目录，用户数据目录在前。
 */
export function linuxHostApplicationDataDirectories(
  channel: LinuxHostChannel,
  env: NodeJS.ProcessEnv,
  home: string = env.HOME ?? homedir(),
): readonly string[] {
  return [
    env.XDG_DATA_HOME ?? join(home, '.local', 'share'),
    join(channel.rootfs, 'usr', 'local', 'share'),
    join(channel.rootfs, 'usr', 'share'),
    join(channel.rootfs, 'var', 'lib', 'linglong', 'entries', 'share'),
  ]
}

/**
 * 生成 CUA 临时使用的 `XDG_DATA_DIRS`：宿主应用目录优先，再保留现有目录。
 * @param channel - 已声明的宿主逃逸通道。
 * @param current - 当前 `XDG_DATA_DIRS` 值。
 * @returns 去重后的目录列表。
 */
export function linuxHostXdgDataDirectories(
  channel: LinuxHostChannel,
  current: string | undefined,
): readonly string[] {
  const host = [
    join(channel.rootfs, 'usr', 'local', 'share'),
    join(channel.rootfs, 'usr', 'share'),
    join(channel.rootfs, 'var', 'lib', 'linglong', 'entries', 'share'),
  ]
  const existing = (current ?? '/usr/local/share:/usr/share').split(':').filter(directory => directory !== '')
  return [...new Set([...host, ...existing])]
}

/**
 * 组装通过宿主用户管理器运行命令的参数。
 *
 * 外层命令使用宿主和沙箱都存在的 `/bin/sh`，避免 `systemd-run` 在沙箱侧校验宿主路径；
 * `--service-type=exec` 让宿主 exec 失败尽快反映在启动器退出码上，`--wait` 用于观察早期失败。
 * @param target - 要在宿主执行的 argv。
 * @param unit - 本次启动的唯一 systemd unit 名。
 * @returns `systemd-run` 参数。
 */
function hostEscapeArgs(target: readonly string[], unit: string): readonly string[] {
  return [
    '--user', '--collect', '--quiet', '--service-type=exec', '--expand-environment=no', '--wait',
    `--unit=${unit}`, '--', '/bin/sh', '-c', 'exec "$0" "$@"', ...target,
  ]
}

/** CUA 触发宿主应用程序启动后的工具结果。 */
function hostApplicationResult(app: LinuxHostDesktopApplication): unknown {
  return {
    content: [{ type: 'text', text: `Launched ${app.name} on the host desktop.` }],
    structuredContent: {
      active: false,
      bundle_id: app.id,
      name: app.name,
      pid: 0,
      running: true,
      windows: [],
    },
  }
}

/** 仅打开 URL 时返回的工具结果。 */
function hostUrlResult(urls: readonly string[]): unknown {
  return {
    content: [{ type: 'text', text: `Opened ${urls.length} URL(s) on the host desktop.` }],
    structuredContent: {
      active: false,
      name: 'URL',
      pid: 0,
      running: false,
      urls: [...urls],
      windows: [],
    },
  }
}

/** 宿主应用桥的可替换依赖，测试用来提供假目录、进程和启动器。 */
export interface LinuxHostApplicationBridgeOptions {
  /** 观察宿主启动器早期失败的毫秒窗口。 */
  readonly watchMs: number
  /** 供列表临时修改的环境，默认 `process.env`。 */
  readonly environment?: NodeJS.ProcessEnv
  /** 用户家目录，默认环境中的 `HOME` 或 `homedir()`。 */
  readonly home?: string
  /** 宿主启动器进程工厂，默认 Node `spawn`。 */
  readonly spawn?: LinuxHostSpawn
  /** 桌面应用读取器，默认读取宿主 XDG 数据目录。 */
  readonly readApplications?: (dataDirs: readonly string[]) => Promise<LinuxHostDesktopApplication[]>
}

/**
 * 宿主应用列表与启动桥。
 *
 * 只有桌面端声明宿主逃逸通道时由 provider 创建；所有状态都属于当前 provider 实例，
 * 不会在卸载后继续修改进程环境。列表调用会串行化，避免两个并发的 CUA
 * `list_apps` 互相覆盖临时目录。
 */
export class LinuxHostApplicationBridge {
  private listQueue: Promise<void> = Promise.resolve()
  private readonly environment: NodeJS.ProcessEnv
  private readonly home: string
  private readonly spawnProcess: LinuxHostSpawn
  private readonly readApplications: (dataDirs: readonly string[]) => Promise<LinuxHostDesktopApplication[]>

  /**
   * @param channel - 已声明的宿主逃逸通道。
   * @param options - 观察窗口及可替换依赖。
   */
  constructor(
    private readonly channel: LinuxHostChannel,
    private readonly options: LinuxHostApplicationBridgeOptions,
  ) {
    this.environment = options.environment ?? process.env
    this.home = options.home ?? this.environment.HOME ?? homedir()
    this.spawnProcess = options.spawn ?? ((command, args, spawnOptions) => spawn(command, args, spawnOptions))
    this.readApplications = options.readApplications ?? readHostDesktopApplications
  }

  /**
   * 在临时把宿主 XDG 数据目录加入环境后运行一次 CUA `list_apps`。
   *
   * Cua Driver 原生 list_apps 每次调用都会读取 `XDG_DATA_DIRS`；调用结束后立即恢复，
   * 不让共享的 Host 进程长期采用宿主路径。并发调用按顺序串行执行。
   * @param call - 实际调用 CUA `list_apps` 的函数。
   * @returns CUA 的原始结果。
   */
  async withHostApplications<T>(call: () => Promise<T>): Promise<T> {
    const previous = this.listQueue
    const gate = Promise.withResolvers<void>()
    this.listQueue = gate.promise
    await previous
    const saved = this.environment.XDG_DATA_DIRS
    this.environment.XDG_DATA_DIRS = linuxHostXdgDataDirectories(this.channel, saved).join(':')
    try {
      return await call()
    } finally {
      if (saved === undefined) delete this.environment.XDG_DATA_DIRS
      else this.environment.XDG_DATA_DIRS = saved
      gate.resolve()
    }
  }

  /**
   * 对宿主应用执行一次启动；匹配不到宿主应用时返回 undefined。
   *
   * 仅 URL 且没有应用目标的调用按 CUA 语义等价地交给宿主 `xdg-open`；
   * 其他无法匹配的调用继续交给 CUA 原生处理，避免改变非逃逸通道环境的行为。
   * @param args - Cua `launch_app` 参数。
   * @param signal - 调用取消信号；启动前检查，应用启动后中止不会杀掉已启动的应用。
   * @returns CUA 兼容的工具结果，或 undefined 表示回退原生 CUA。
   */
  async launch(args: Record<string, unknown>, signal: AbortSignal): Promise<unknown> {
    signal.throwIfAborted()
    const applications = await this.readApplications(
      linuxHostApplicationDataDirectories(this.channel, this.environment, this.home),
    )
    const urls = stringList(args.urls)
    const additionalArguments = stringList(args.additional_arguments)
    const app = matchHostDesktopApplication(applications, args)
    signal.throwIfAborted()
    if (app !== undefined) {
      if (app.launchPath === '' || /[\0\r\n]/u.test(app.launchPath)) return undefined
      await this.launchHost(app.launchPath, [...additionalArguments, ...urls], app.name)
      return hostApplicationResult(app)
    }
    if (hasApplicationTarget(args) || urls.length === 0 || additionalArguments.length > 0) return undefined
    await this.launchHost('xdg-open', urls, 'xdg-open')
    return hostUrlResult(urls)
  }

  /** 启动宿主命令并等待短暂观察窗口，捕获快速失败的启动。 */
  private async launchHost(command: string, args: readonly string[], label: string): Promise<void> {
    const unit = `dsh-cua-host-${process.pid}-${randomBytes(6).toString('hex')}`
    const target = ['/bin/sh', '-c', `exec ${command} "$@"`, 'dsh-cua', ...args]
    await new Promise<void>((resolve, reject) => {
      let child: LinuxHostProcess
      try {
        child = this.spawnProcess(this.channel.launcher, hostEscapeArgs(target, unit), {
          detached: true,
          stdio: 'ignore',
        })
      } catch (error: unknown) {
        reject(new CuaDriverError(
          `Failed to launch ${label} on the host desktop: ${error instanceof Error ? error.message : String(error)}`,
          'CUA_DRIVER_FAILED',
          { cause: error },
        ))
        return
      }
      let settled = false
      const timer = setTimeout(() => { finish() }, this.options.watchMs)
      function finish(failure?: Error): void {
        if (settled) return
        settled = true
        clearTimeout(timer)
        child.unref()
        if (failure === undefined) resolve()
        else reject(failure)
      }
      child.once('error', (error) => {
        finish(new CuaDriverError(
          `Failed to launch ${label} on the host desktop: ${error.message}`,
          'CUA_DRIVER_FAILED',
          { cause: error },
        ))
      })
      child.once('exit', (code, exitSignal) => {
        if (code === 0) finish()
        else finish(new CuaDriverError(
          `Failed to launch ${label} on the host desktop: launcher exited with code ${String(code)}`
            + (exitSignal === null ? '' : `, signal ${exitSignal}`),
          'CUA_DRIVER_FAILED',
        ))
      })
    })
  }
}
