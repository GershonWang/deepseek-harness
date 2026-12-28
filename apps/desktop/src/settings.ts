/** Startup policy for optional Electron shell preferences, independent of the Host. */
import { DesktopSettingsFile, resolveDesktopAttention, type DesktopAttentionPreferences, type DesktopUpdatePreferences } from './settings-file.ts'
import { parseWindowState, type DesktopWindowState } from './window-state.ts'

/** Startup preferences for the Linux tray and optional test-auth popup. */
export interface DesktopSettings {
  readonly linuxTrayEnabled: boolean
  readonly updates: Pick<DesktopUpdatePreferences, 'allowTestAuthPopupWindow'>
  /**
   * 上次退出时的主窗口几何。
   *
   * 只在启动时读一次：设计上窗口几何属于「下次启动」的状态，运行期修改不影响当前窗口。
   * 从未保存、文件缺失或字段损坏时为 `undefined`，调用方据此回退默认尺寸并居中。
   */
  readonly window: DesktopWindowState | undefined
  /** Per-event desktop reminders; missing or malformed entries stay enabled. */
  readonly attention: DesktopAttentionPreferences
}

/**
 * Initialize the shared document explicitly at startup, then resolve shell preferences independently.
 *
 * Geometry is parsed independently of the other fields: a corrupt `window` entry must not
 * suspend update handling, and an unreadable document simply yields no saved geometry.
 * @param userData - Electron userData, independent of DSH_HOME.
 * @param defaultChannel - Package default for installations without a saved channel.
 * @returns Resolved startup preferences. The Linux tray and all reminder switches default on; the test-auth popup defaults off.
 */
export async function readDesktopSettings(userData: string, defaultChannel: 'stable' | 'develop' = 'stable'): Promise<DesktopSettings> {
  const file = new DesktopSettingsFile(userData)
  const initialized = await file.initialize(defaultChannel)
  const writeError = initialized.kind === 'error' && initialized.error.problem.kind === 'write' ? initialized.error : undefined
  const result = writeError ? await file.read() : initialized
  if (writeError) {
    try { console.warn(`desktop settings: initialization failed for ${file.path}, will recheck on next startup`, writeError) } catch (_error) {
      // Logging must not block updates.
    }
  }
  const window = result.kind === 'ready' ? parseWindowState(result.document.window) : undefined
  const attention = resolveDesktopAttention(result.kind === 'ready' ? result.document.attention : undefined)
  const preference = result.kind === 'ready' ? result.fields.allowTestAuthPopupWindow : undefined
  const tray = result.kind === 'ready' ? result.fields.linuxTrayEnabled : undefined
  if (tray?.kind === 'invalid') {
    try { console.warn(`desktop settings: ${file.path}: linuxTrayEnabled must be a boolean`) } catch (_logError) {
      // An unavailable diagnostic stream must not block startup or discard other preferences.
    }
  }
  const linuxTrayEnabled = tray?.kind === 'valid' ? tray.value : true
  if (preference?.kind === 'valid') return { linuxTrayEnabled, updates: { allowTestAuthPopupWindow: preference.value }, window, attention }
  const error = result.kind === 'error' ? result.error : preference?.kind === 'invalid' ? preference.error : undefined
  if (error) {
    try { console.warn(`desktop settings: ${file.path}: using defaults because settings could not be loaded`, error) } catch (_logError) {
      // Optional popup settings remain disabled even when diagnostic output is unavailable.
    }
  }
  return { linuxTrayEnabled, updates: { allowTestAuthPopupWindow: false }, window, attention }
}
