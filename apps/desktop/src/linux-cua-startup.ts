/**
 * Linux 自动电脑操作的启动期开关判断。
 *
 * Linux 的可访问性总线和 Chromium 渲染器可访问性必须在应用初始化早期决定是否开启；
 * 这里只读取 Desktop profile 的可选组合包选择与用户设置，不启动插件或原生组件，
 * 让未同意启用自动电脑操作的用户保持原有桌面行为。
 *
 * @module @deepseek-ai/dsh-desktop/linux-cua-startup
 */

import { join } from 'node:path'
import { loadOptionalPatches, readProfileManifest } from '@deepseek-ai/dsh-app-boot'
import { LINUX_CUA_BUNDLE } from '@deepseek-ai/dsh-official-bundles'

/** Desktop profile 的 manifest 定位参数。 */
const PROFILE_NAME = 'dsh'

/** Desktop profile 的用户 patch 文件名。 */
const PROFILE_PATCH = 'cordis.patch.yml'

/**
 * 判断当前 Desktop profile 是否已由用户启用 Linux 自动电脑操作。
 *
 * 只有在 Linux 可选组合包已列入 profile bundles，且 `ui-cua` 行未被禁用、
 * 其配置没有显式关闭时才返回 true。读取失败时按未启用处理，避免误启动随包
 * AT-SPI 总线或修改宿主可访问性设置。
 * @param profileDir - Desktop profile 目录。
 * @returns 是否应在启动阶段启用 Linux 自动电脑操作资源。
 */
export function linuxCuaEnabledAtStartup(profileDir: string): boolean {
  let bundles: readonly string[]
  try {
    const manifest = readProfileManifest(PROFILE_NAME, profileDir)
    const declared = manifest.dsh?.profile?.bundles
    if (!Array.isArray(declared)) return false
    bundles = declared
  } catch {
    // profile 缺失或损坏时由后续启动流程报告，不能据此主动启用可访问性资源。
    return false
  }
  if (!bundles.includes(LINUX_CUA_BUNDLE)) return false

  let rowDisabled = false
  let enabled = true
  try {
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
  } catch {
    return false
  }
  return !rowDisabled && enabled
}
