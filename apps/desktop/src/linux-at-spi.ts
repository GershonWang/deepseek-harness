/**
 * Linux 随包 AT-SPI 可访问性总线。
 *
 * 玲珑基础镜像与宿主可能都没有 at-spi2-core：没有 `org.a11y.Bus` 时，Chromium 与
 * GTK 应用不会暴露可访问性树，Cua Driver 只能截图，无法按元素操作。本模块使用
 * 打包进应用前缀的 at-spi 二进制启动总线（或复用已有的总线），并确保
 * `toolkit-accessibility` 打开。
 *
 * @module @deepseek-ai/dsh-desktop/linux-at-spi
 */

import { execFile, spawn } from 'node:child_process'
import type { ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** 应用前缀内 at-spi 资产的相对目录。 */
const ASSETS_RELATIVE = join('share', 'dsh-atspi')

/** 上游 `accessibility.conf` 中的 service 目录占位。 */
const SERVICE_DIR_MARKER = '/usr/share/dbus-1/accessibility-services'

/** 与构建期修补后的启动器字符串一致的配置文件名（相对配置目录）。 */
export const LINUX_ATSPI_CONFIG_NAME = 'atspi-accessibility.conf'

/** a11y 总线上 registryd 的服务名与激活文件名。 */
const REGISTRY_SERVICE_NAME = 'org.a11y.atspi.Registry'
const REGISTRY_SERVICE_FILE = `${REGISTRY_SERVICE_NAME}.service`

/** 探测与 gsettings 调用的超时毫秒数；慢总线不能拖住应用启动。 */
const COMMAND_TIMEOUT_MS = 1_500

/** 停止子进程时的宽限毫秒数。 */
const STOP_TIMEOUT_MS = 2_000

/** 等待被停止进程退出时的轮询间隔，毫秒。 */
const STOP_POLL_INTERVAL_MS = 50

/** 已启动的 AT-SPI 总线句柄。 */
export interface LinuxAccessibilityBus {
  /** 停止本进程启动的总线启动器与它激活的 registryd；未拥有总线时不应调用。 */
  dispose(): Promise<void>
}

/** 一次可访问性激活的清理句柄，负责停止本次启动的总线并恢复本次修改的全局设置。 */
export interface LinuxAccessibilityActivation {
  /** 幂等清理；重复调用不会再次停止总线或改写全局设置。 */
  dispose(): Promise<void>
}

/**
 * 由应用安装前缀得到随包 at-spi 资源目录。
 * @param prefix - 应用前缀（例如 `/opt/apps/com.deepseek.dsh-desktop/files`）。
 * @returns at-spi 二进制与配置模板所在的目录。
 */
export function linuxAtSpiAssetsDir(prefix: string): string {
  return join(prefix, ASSETS_RELATIVE)
}

/**
 * 判断随包 AT-SPI 总线资产是否完整。
 * @param prefix - 应用安装前缀。
 * @returns 所需启动器、注册表守护进程与配置模板都存在时为 true。
 */
export function hasLinuxAtSpiAssets(prefix: string): boolean {
  const assetsDir = linuxAtSpiAssetsDir(prefix)
  return existsSync(join(assetsDir, 'at-spi-bus-launcher'))
    && existsSync(join(assetsDir, 'at-spi2-registryd'))
    && existsSync(join(assetsDir, 'accessibility.conf'))
}

/**
 * 用运行时 service 目录替换 `accessibility.conf` 模板中的占位路径。
 *
 * 上游模板把 service 目录写死为 `/usr/share/dbus-1/accessibility-services`，容器
 * `/usr` 不可写，因此只能把模板带进运行时目录并重写这一项。
 * @param template - 上游 `accessibility.conf` 内容。
 * @param servicesDir - 运行时生成的 service 目录绝对路径。
 * @returns 改写后的配置；模板缺少占位路径时返回 undefined。
 */
export function renderAccessibilityConfig(template: string, servicesDir: string): string | undefined {
  if (!template.includes(SERVICE_DIR_MARKER)) return undefined
  return template.split(SERVICE_DIR_MARKER).join(servicesDir)
}

/**
 * 生成 a11y 总线上的 registryd 激活文件。
 * @param registrydPath - 随包 `at-spi2-registryd` 的绝对路径。
 * @returns D-Bus service 文件内容。
 */
export function renderRegistryService(registrydPath: string): string {
  return `[D-BUS Service]\nName=${REGISTRY_SERVICE_NAME}\nExec=${registrydPath}\n`
}

/**
 * 判断一个进程中执行的是否为指定可执行文件。
 * @param pid - 进程号。
 * @param executablePath - 与 argv[0] 精确比较的绝对路径。
 * @param procRoot - 进程文件系统根目录，测试可传入伪造目录。
 * @returns 该进程的 argv[0] 是否等于指定路径。
 */
async function runsExecutable(pid: number, executablePath: string, procRoot: string): Promise<boolean> {
  try {
    const cmdline = await readFile(join(procRoot, String(pid), 'cmdline'), 'utf8')
    return cmdline.split('\0')[0] === executablePath
  } catch {
    // 进程已退出或无权读取时，不再视为匹配，避免误杀无关进程。
    return false
  }
}

/**
 * 扫描进程列表，找出 argv[0] 等于指定可执行文件的进程。
 *
 * 由 dbus-daemon 激活的 `at-spi2-registryd` 会自守护，脱离启动器后仍留在
 * 会话中；退出时按命令行精确匹配才能只清理本次随包启动的实例。
 * @param executablePath - 随包 registryd 的绝对路径。
 * @param procRoot - 进程文件系统根目录，默认 `/proc`。
 * @returns 匹配的进程号列表。
 */
export async function processIdsForExecutable(executablePath: string, procRoot = '/proc'): Promise<number[]> {
  let entries: string[]
  try {
    entries = await readdir(procRoot)
  } catch {
    // 没有可读的 proc 文件系统时不清理任何进程。
    return []
  }
  const matches: number[] = []
  for (const entry of entries) {
    if (!/^\d+$/u.test(entry)) continue
    const pid = Number(entry)
    if (!Number.isSafeInteger(pid) || pid <= 0) continue
    if (await runsExecutable(pid, executablePath, procRoot)) matches.push(pid)
  }
  return matches
}

/** 延迟指定毫秒，用于轮询进程退出。 */
function delay(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms) })
}

/**
 * 停止本次启动的随包 registryd 实例。
 * @param executablePath - 随包 registryd 的绝对路径。
 */
async function stopRegistryd(executablePath: string): Promise<void> {
  const initial = await processIdsForExecutable(executablePath)
  if (initial.length === 0) return
  for (const pid of initial) {
    try {
      process.kill(pid, 'SIGTERM')
    } catch {
      // 进程可能已退出。
    }
  }
  const deadline = Date.now() + STOP_TIMEOUT_MS
  let remaining = initial
  while (remaining.length > 0 && Date.now() < deadline) {
    await delay(STOP_POLL_INTERVAL_MS)
    remaining = []
    for (const pid of initial) {
      if (await runsExecutable(pid, executablePath, '/proc')) remaining.push(pid)
    }
  }
  if (remaining.length === 0) return
  for (const pid of remaining) {
    // 轮询期间 pid 可能被复用；只有仍运行同一可执行文件时才强制结束。
    if (!(await runsExecutable(pid, executablePath, '/proc'))) continue
    try {
      process.kill(pid, 'SIGKILL')
    } catch {
      // 进程可能刚好退出。
    }
  }
  await delay(STOP_POLL_INTERVAL_MS)
}

/**
 * 判断 `dbus-send` 的 GetAddress 返回是否给出了可用地址。
 * @param stdout - `dbus-send --print-reply` 的标准输出。
 * @returns 返回中是否包含 Unix 套接字地址。
 */
export function hasAccessibilityBusAddress(stdout: string): boolean {
  return /string "unix:/.test(stdout)
}

/** 以固定超时同步执行一个辅助命令并收集标准输出。 */
function runCommand(command: string, args: readonly string[], env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { env, timeout: COMMAND_TIMEOUT_MS }, (error, stdout) => {
      if (error !== null) reject(new Error(`desktop at-spi: command failed: ${error.message}`, { cause: error }))
      else resolve(stdout)
    })
  })
}

/** 会话总线上是否已有 `org.a11y.Bus` 并返回地址。 */
async function accessibilityBusAvailable(env: NodeJS.ProcessEnv): Promise<boolean> {
  try {
    const stdout = await runCommand(
      'dbus-send',
      ['--session', '--print-reply', '--dest=org.a11y.Bus', '/org/a11y/bus', 'org.a11y.Bus.GetAddress'],
      env,
    )
    return hasAccessibilityBusAddress(stdout)
  } catch {
    // 没有所有者或没有 dbus-send 都按“尚未提供总线”处理，交给启动器尝试。
    return false
  }
}

/**
 * 打开 `toolkit-accessibility`，让 GTK/Chromium 的桥接器连接可访问性总线。
 * @param env - 子进程环境，需包含会话总线地址。
 * @returns 本次是否把原本未开启的设置改为 `true`；已开启或设置失败时为 false。
 */
export async function ensureToolkitAccessibility(env: NodeJS.ProcessEnv): Promise<boolean> {
  try {
    const enabled = (await runCommand(
      'gsettings', ['get', 'org.gnome.desktop.interface', 'toolkit-accessibility'], env,
    )).trim()
    if (enabled === 'true') return false
    await runCommand(
      'gsettings', ['set', 'org.gnome.desktop.interface', 'toolkit-accessibility', 'true'], env,
    )
    return true
  } catch (error) {
    console.warn('desktop: toolkit-accessibility 设置失败', error)
    return false
  }
}

/**
 * 写入 `toolkit-accessibility`，用于关闭自动电脑操作时恢复本次启用前的设置。
 * @param env - 子进程环境，需包含会话总线地址。
 * @param enabled - 要写入的开关值。
 */
export async function setToolkitAccessibility(env: NodeJS.ProcessEnv, enabled: boolean): Promise<void> {
  try {
    await runCommand(
      'gsettings', ['set', 'org.gnome.desktop.interface', 'toolkit-accessibility', String(enabled)], env,
    )
  } catch (error) {
    console.warn('desktop: toolkit-accessibility 恢复失败', error)
  }
}

/**
 * 在 Linux 上确保可访问性总线由随包资产提供。
 *
 * 资产缺失（非玲珑打包或开发运行）时静默返回 undefined；已有 `org.a11y.Bus`
 * 时复用且不接管清理。只有本进程启动的启动器才返回句柄。默认会写入
 * `toolkit-accessibility`；需要记录并恢复该设置的调用方应使用
 * {@link activateLinuxAccessibility}，或传入 `manageToolkitAccessibility: false` 自行管理。
 * @param prefix - 应用前缀，来自 `packagedAppRoot(process.execPath)`。
 * @param env - 子进程环境，默认继承当前进程。
 * @param options - 是否由本函数管理 toolkit-accessibility。
 * @returns 已启动总线的清理句柄，或 undefined。
 */
export async function startLinuxAccessibility(
  prefix: string,
  env: NodeJS.ProcessEnv = process.env,
  options: { readonly manageToolkitAccessibility?: boolean } = {},
): Promise<LinuxAccessibilityBus | undefined> {
  if (!hasLinuxAtSpiAssets(prefix)) return undefined
  const assetsDir = linuxAtSpiAssetsDir(prefix)
  const launcherPath = join(assetsDir, 'at-spi-bus-launcher')
  const registrydPath = join(assetsDir, 'at-spi2-registryd')
  const templatePath = join(assetsDir, 'accessibility.conf')

  // 动态激活由 activateLinuxAccessibility 记录并恢复该设置，避免重复写入或错误清理。
  if (options.manageToolkitAccessibility !== false) await ensureToolkitAccessibility(env)
  if (await accessibilityBusAvailable(env)) return undefined

  const runtimeDir = join(env.XDG_RUNTIME_DIR ?? tmpdir(), 'dsh-atspi')
  const servicesDir = join(runtimeDir, 'services')
  let config: string | undefined
  try {
    await mkdir(runtimeDir, { recursive: true, mode: 0o700 })
    await mkdir(servicesDir, { recursive: true, mode: 0o700 })
    config = renderAccessibilityConfig(await readFile(templatePath, 'utf8'), servicesDir)
    if (config === undefined) {
      console.warn('desktop: at-spi 配置模板缺少 servicedir，跳过可访问性总线')
      return undefined
    }
    await writeFile(join(runtimeDir, LINUX_ATSPI_CONFIG_NAME), config, { mode: 0o600 })
    await writeFile(
      join(servicesDir, REGISTRY_SERVICE_FILE),
      renderRegistryService(registrydPath),
      { mode: 0o600 },
    )
  } catch (error) {
    console.warn('desktop: at-spi 运行时配置生成失败', error)
    return undefined
  }

  let child: ChildProcess
  try {
    child = spawn(launcherPath, ['--launch-immediately'], {
      cwd: runtimeDir,
      env,
      stdio: ['ignore', 'ignore', 'pipe'],
    })
  } catch (error) {
    console.warn('desktop: at-spi 启动器无法启动', error)
    return undefined
  }

  let disposed = false
  let exited = false
  const hasExited = (): boolean => exited
  const stderr: string[] = []
  child.stderr?.on('data', (chunk: Buffer) => {
    if (stderr.length < 8) stderr.push(chunk.toString('utf8').trim())
  })
  let settleExit: () => void = () => {}
  const exitPromise = new Promise<void>((resolve) => { settleExit = resolve })
  child.once('exit', (code, signal) => {
    exited = true
    settleExit()
    if (!disposed) {
      console.warn(`desktop: at-spi 启动器退出（code=${String(code)} signal=${String(signal)}）`, stderr.join(' '))
    }
  })
  child.once('error', (error) => {
    exited = true
    settleExit()
    console.warn('desktop: at-spi 启动器进程错误', error)
  })
  console.info('desktop: 已启动内置 AT-SPI 可访问性总线')

  return {
    async dispose(): Promise<void> {
      if (disposed) return
      disposed = true
      if (!exited) {
        child.kill('SIGTERM')
        await Promise.race([exitPromise, new Promise<void>((resolve) => { setTimeout(resolve, STOP_TIMEOUT_MS) })])
        if (!hasExited()) {
          child.kill('SIGKILL')
          await exitPromise
        }
      }
      // registryd 由 dbus-daemon 激活后会自守护，启动器退出并不会带走它。
      await stopRegistryd(registrydPath)
    },
  }
}

/**
 * 动态启停可访问性总线并恢复本次修改的全局设置。
 *
 * 资产缺失时返回 undefined；已有 `org.a11y.Bus` 时复用它但不会停止它。关闭句柄会停止
 * 本进程启动的总线，并仅在本次确实把 `toolkit-accessibility` 从未开启改为开启时恢复原值，
 * 不覆盖用户原本已开启的全局无障碍偏好。
 * @param prefix - 应用安装前缀。
 * @param env - 子进程环境，默认继承当前进程。
 * @returns 激活句柄，或资产缺失时为 undefined。
 */
export async function activateLinuxAccessibility(
  prefix: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<LinuxAccessibilityActivation | undefined> {
  if (!hasLinuxAtSpiAssets(prefix)) return undefined
  const toolkitChanged = await ensureToolkitAccessibility(env)
  let bus: LinuxAccessibilityBus | undefined
  try {
    bus = await startLinuxAccessibility(prefix, env, { manageToolkitAccessibility: false })
  } catch (error) {
    if (toolkitChanged) await setToolkitAccessibility(env, false)
    throw error
  }
  let disposed = false
  return {
    async dispose(): Promise<void> {
      if (disposed) return
      disposed = true
      try {
        await bus?.dispose()
      } finally {
        if (toolkitChanged) await setToolkitAccessibility(env, false)
      }
    },
  }
}
