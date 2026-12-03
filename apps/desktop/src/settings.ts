/** Startup policy for optional Electron shell preferences, independent of the Host. */
import { DesktopSettingsFile, type DesktopUpdatePreferences } from './settings-file.ts'
import { parseWindowState, type DesktopWindowState } from './window-state.ts'

/** Resolved popup preference; channel failures do not disable a valid popup preference. */
export interface DesktopSettings {
  readonly updates: Pick<DesktopUpdatePreferences, 'allowTestAuthPopupWindow'>
  /**
   * 上次退出时的主窗口几何。
   *
   * 只在启动时读一次：设计上窗口几何属于「下次启动」的状态，运行期修改不影响当前窗口。
   * 从未保存、文件缺失或字段损坏时为 `undefined`，调用方据此回退默认尺寸并居中。
   */
  readonly window: DesktopWindowState | undefined
}

/**
 * Initialize the shared document explicitly at startup, then resolve the popup preference.
 *
 * Geometry is parsed independently of the update fields: a corrupt `window` entry must not
 * suspend update handling, and an unreadable document simply yields no saved geometry.
 * @param userData - Electron userData, independent of DSH_HOME.
 * @returns Validated popup preference, or false with a diagnostic on failure; changes require restart.
 */
export async function readDesktopSettings(userData: string): Promise<DesktopSettings> {
  const file = new DesktopSettingsFile(userData)
  const result = await file.initialize()
  const window = result.kind === 'ready' ? parseWindowState(result.document.window) : undefined
  const preference = result.kind === 'ready' ? result.fields.allowTestAuthPopupWindow : undefined
  if (preference?.kind === 'valid') return { updates: { allowTestAuthPopupWindow: preference.value }, window }
  const error = result.kind === 'error' ? result.error : preference?.kind === 'invalid' ? preference.error : undefined
  if (error) {
    try { console.warn(`desktop settings: ${file.path}: using defaults because settings could not be loaded`, error) } catch (_logError) {
      // Optional popup settings remain disabled even when diagnostic output is unavailable.
    }
  }
  return { updates: { allowTestAuthPopupWindow: false }, window }
}
