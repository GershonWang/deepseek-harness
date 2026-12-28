/**
 * Linux 自动电脑操作的启动期开关判断。
 *
 * 这里读取 Desktop profile 的用户设置，不启动插件或原生组件。判断规则与 macOS、
 * Windows 的内置“自动电脑操作”开关一致：默认开启，只有显式关闭或禁用时跳过。
 * 启动阶段与运行期 profile 监听共用同一套有效值计算；后者需要区分配置读取失败与
 * 显式关闭，因此使用会抛出解析错误的严格读取函数。
 *
 * @module @deepseek-ai/dsh-desktop/linux-cua-startup
 */

import { join } from 'node:path'
import { loadOptionalPatches } from '@deepseek-ai/dsh-app-boot'

/** Desktop profile 的名称。 */
const PROFILE_NAME = 'dsh'

/** Desktop profile 的用户 patch 文件名。 */
const PROFILE_PATCH = 'cordis.patch.yml'

/**
 * 读取当前 Desktop profile 是否启用了 Linux 自动电脑操作。
 *
 * 与 `ui-cua` 的 `enabled` 开关默认值一致，没有显式关闭或禁用 `ui-cua` 行时返回 true。
 * @param profileDir - Desktop profile 目录。
 * @returns 当前有效开关值。
 * @throws 当 profile patch 无法解析时抛出，调用方决定如何降级。
 */
export function readLinuxCuaEnabled(profileDir: string): boolean {
  let rowDisabled = false
  let enabled = true
  const patches = loadOptionalPatches(PROFILE_NAME, join(profileDir, PROFILE_PATCH)) ?? []
  for (const patch of patches) {
    if (patch.id !== 'ui-cua') continue
    if (patch.disabled === true) rowDisabled = true
    else if (patch.disabled === false) rowDisabled = false
    const config: unknown = patch.config
    if (config !== null && typeof config === 'object' && !Array.isArray(config)) {
      const value = (config as Record<string, unknown>).enabled
      if (typeof value === 'boolean') enabled = value
    }
  }
  return !rowDisabled && enabled
}

/**
 * 启动阶段的安全读取：配置损坏时按未启用处理，避免误启用可访问性资源。
 * @param profileDir - Desktop profile 目录。
 * @returns 当前有效开关值；读取失败时返回 false。
 */
export function linuxCuaEnabledAtStartup(profileDir: string): boolean {
  try {
    return readLinuxCuaEnabled(profileDir)
  } catch {
    return false
  }
}
