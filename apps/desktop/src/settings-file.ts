/** Shared shell settings storage; reads have no side effects and fields fail independently. */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { withFileLock, writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'
import { z } from 'zod'
import type { DesktopWindowState } from './window-state.ts'

/** Current generation written on startup initialization, legacy migration, and explicit UI saves. */
export const DESKTOP_SETTINGS_VERSION = '1' as const

const preferencesSchema = z.object({
  allowTestAuthPopupWindow: z.boolean(),
  channel: z.enum(['nightly', 'stable', 'develop']),
  channelUnlocked: z.boolean(),
})
/** Per-event desktop reminders; only an explicit boolean in the file changes a category. */
export type DesktopAttentionPreferences = {
  readonly approval: boolean
  readonly askUser: boolean
  readonly reminder: boolean
  readonly message: boolean
  readonly jobDone: boolean
  readonly goalDone: boolean
  readonly teamDone: boolean
  readonly report: boolean
  readonly sessionDone: boolean
}
const attentionKeys = ['approval', 'askUser', 'reminder', 'message', 'jobDone', 'goalDone', 'teamDone', 'report', 'sessionDone'] as const
const documentSchema = z.looseObject({
  version: z.literal(DESKTOP_SETTINGS_VERSION).optional(),
  updates: z.looseObject({}).optional(),
  attention: z.looseObject({}).optional(),
  // 窗口几何故意只做「是个对象」的宽松校验：字段级校验在 window-state 里独立完成，
  // 一个损坏的坐标不能把整份文档判成结构错误，否则更新通道会跟着停摆。
  window: z.looseObject({}).optional(),
})

/** Known field values before consumers supply defaults for absent fields. */
export type DesktopUpdatePreferences = z.infer<typeof preferencesSchema>
/** Unknown root and updates fields survive a read-modify-write operation. */
export type DesktopSettingsDocument = z.infer<typeof documentSchema>
/** Handling-relevant failure details; validation failures never include document contents. */
export type DesktopSettingsProblem =
  | { kind: 'read' }
  | { kind: 'invalid'; reason: 'json' | 'structure' }
  | { kind: 'invalid'; reason: 'field'; field: keyof DesktopSettingsValues }
  | { kind: 'write'; operation: 'initialize' | 'save' | 'save-attention' | 'save-window'; effect: 'unchanged' | 'unknown' | 'written' }

/** A storage or validation failure; business consumers decide fallback or suspension. */
export class DesktopSettingsFileError extends Error {
  /**
   * @param problem - Stable failure classification and mutation outcome, when applicable.
   * @param path - Settings file location, never file contents.
   * @param options - Original filesystem error, when available.
   */
  constructor(readonly problem: DesktopSettingsProblem, readonly path: string, options?: ErrorOptions) {
    super(`desktop settings: ${problem.kind}: ${path}`, options)
  }
}

/** Absence permits a caller default; an invalid explicit field does not. */
export type DesktopSettingsField<T> =
  | { kind: 'absent' }
  | { kind: 'valid'; value: T }
  | { kind: 'invalid'; error: DesktopSettingsFileError }

type DesktopSettingsValues = DesktopUpdatePreferences & { linuxTrayEnabled: boolean }
type DesktopSettingsFields = { [K in keyof DesktopSettingsValues]: DesktopSettingsField<DesktopSettingsValues[K]> }

/** File state and independent field results; a missing file is never implicitly created. */
export type DesktopSettingsRead =
  | { kind: 'missing' }
  | { kind: 'error'; error: DesktopSettingsFileError }
  | {
    kind: 'ready'
    document: DesktopSettingsDocument
    fields: DesktopSettingsFields
  }

function field<T>(schema: z.ZodType<T>, value: unknown, name: keyof DesktopSettingsValues, path: string): DesktopSettingsField<T> {
  if (value === undefined) return { kind: 'absent' }
  const result = schema.safeParse(value)
  return result.success ? { kind: 'valid', value: result.data }
    : { kind: 'invalid', error: new DesktopSettingsFileError({ kind: 'invalid', reason: 'field', field: name }, path) }
}

function hasInvalidField(fields: DesktopSettingsFields): boolean {
  return fields.linuxTrayEnabled.kind === 'invalid'
    || fields.allowTestAuthPopupWindow.kind === 'invalid'
    || fields.channel.kind === 'invalid'
    || fields.channelUnlocked.kind === 'invalid'
}

function needsInitialization(current: Extract<DesktopSettingsRead, { kind: 'ready' }>): boolean {
  return !hasInvalidField(current.fields)
    && (current.document.version !== DESKTOP_SETTINGS_VERSION || current.fields.channel.kind === 'absent')
}

function migrateLegacyDocument(document: DesktopSettingsDocument): DesktopSettingsDocument {
  if (document.updates === undefined) return { ...document, version: DESKTOP_SETTINGS_VERSION }
  const { channelUnlocked: _legacyUnlocked, ...updates } = document.updates
  const migratedUpdates = updates.channel === 'nightly' ? { ...updates, channel: 'stable' as const } : updates
  return { ...document, version: DESKTOP_SETTINGS_VERSION, updates: migratedUpdates }
}

/**
 * Validate a channel at the IPC boundary using the same schema as file loading.
 * @param value - Untrusted input.
 * @returns Whether the input is a supported channel.
 */
export function isDesktopUpdateChannel(value: unknown): value is DesktopUpdatePreferences['channel'] {
  return preferencesSchema.shape.channel.safeParse(value).success
}

/**
 * Resolve the reminder switches from a loose settings field.
 *
 * An absent entry, a non-object value, or a non-boolean field stays enabled; only
 * an explicit `false` disables a category.
 * @param value - Raw `attention` field from a settings document.
 * @returns The resolved switches for every event category.
 */
export function resolveDesktopAttention(value: unknown): DesktopAttentionPreferences {
  const parsed = z.looseObject({}).safeParse(value)
  const source: Record<string, unknown> = parsed.success ? parsed.data : {}
  const enabled = (key: typeof attentionKeys[number]): boolean => {
    const candidate = z.boolean().safeParse(source[key])
    return candidate.success ? candidate.data : true
  }
  return {
    approval: enabled('approval'),
    askUser: enabled('askUser'),
    reminder: enabled('reminder'),
    message: enabled('message'),
    jobDone: enabled('jobDone'),
    goalDone: enabled('goalDone'),
    teamDone: enabled('teamDone'),
    report: enabled('report'),
    sessionDone: enabled('sessionDone'),
  }
}

/**
 * Resolve the document shared by shell preferences and update channels.
 * @param userData - Electron userData, independent of Host and DSH_HOME.
 * @returns Settings file path without filesystem changes.
 */
function desktopSettingsPath(userData: string): string {
  return join(userData, 'desktop', 'settings.json')
}

/** File operations do not watch, cache, choose defaults or apply runtime preferences. */
export class DesktopSettingsFile {
  readonly path: string

  /** @param userData - Electron userData, independent of Host and DSH_HOME. */
  constructor(userData: string) { this.path = desktopSettingsPath(userData) }

  /** @returns Fresh file and field states; performs no creation or repair. */
  async read(): Promise<DesktopSettingsRead> {
    let raw: string
    try { raw = await readFile(this.path, 'utf8') } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { kind: 'missing' }
      return { kind: 'error', error: new DesktopSettingsFileError({ kind: 'read' }, this.path, { cause: error }) }
    }
    let value: unknown
    try { value = JSON.parse(raw) } catch (_error) {
      // SyntaxError can quote user content; diagnostics expose only the file and failure category.
      return { kind: 'error', error: new DesktopSettingsFileError({ kind: 'invalid', reason: 'json' }, this.path) }
    }
    return this.inspect(value)
  }

  private inspect(value: unknown): DesktopSettingsRead {
    const result = documentSchema.safeParse(value)
    if (!result.success) return { kind: 'error', error: new DesktopSettingsFileError({ kind: 'invalid', reason: 'structure' }, this.path) }
    const document = result.data
    return { kind: 'ready', document, fields: {
      linuxTrayEnabled: field(z.boolean(), document.linuxTrayEnabled, 'linuxTrayEnabled', this.path),
      allowTestAuthPopupWindow: field(preferencesSchema.shape.allowTestAuthPopupWindow,
        document.updates?.allowTestAuthPopupWindow, 'allowTestAuthPopupWindow', this.path),
      channel: field(preferencesSchema.shape.channel, document.updates?.channel, 'channel', this.path),
      channelUnlocked: field(preferencesSchema.shape.channelUnlocked,
        document.updates?.channelUnlocked, 'channelUnlocked', this.path),
    } }
  }

  /**
   * Explicit startup initialization: creates version 1 defaults when missing and migrates valid
   * unversioned documents to version 1 by resetting legacy nightly preferences to stable.
   * Invalid documents or files with invalid fields are never rewritten.
   * @param defaultChannel - Package channel to persist only when no channel is present.
   * @returns Current file state after creation or migration, or a structured failure.
   */
  async initialize(defaultChannel: 'stable' | 'develop' = 'stable'): Promise<DesktopSettingsRead> {
    const current = await this.read()
    if (current.kind === 'error') return current
    if (current.kind === 'ready' && !needsInitialization(current)) {
      return current
    }
    try { return await this.mutate({ kind: 'initialize', defaultChannel }) } catch (error) {
      if (!(error instanceof DesktopSettingsFileError)) throw error
      return { kind: 'error', error }
    }
  }

  /**
   * Patch known fields under the shared writer lock, preserving unknown and unrelated invalid fields.
   * Malformed JSON/structure is rejected; a missing document starts empty. External editors must
   * not write concurrently. No runtime settings change here. Write errors distinguish unchanged,
   * uncertain write completion, and a committed write whose lock cleanup failed; no rollback is attempted.
   * Legacy nightly eligibility is discarded on the first versioned write.
   * @param updates - Typed fields to replace; other fields retain their migrated values.
   * @returns After atomic replacement and lock release; otherwise throws DesktopSettingsFileError.
   */
  async saveUpdates(updates: Partial<DesktopUpdatePreferences>): Promise<void> {
    const result = await this.mutate({ kind: 'save', updates })
    if (result.kind === 'error') throw result.error
  }

  /**
   * Persist the reminder switches without touching update preferences or window geometry.
   *
   * Like every versioned write, an unversioned document is migrated first. Unknown fields in
   * the document and the attention object survive the read-modify-write.
   * @param preferences - Resolved switches to replace the `attention` field.
   * @returns After atomic replacement and lock release; otherwise throws DesktopSettingsFileError.
   */
  async saveAttention(preferences: DesktopAttentionPreferences): Promise<void> {
    const result = await this.mutate({ kind: 'save-attention', attention: { ...preferences } })
    if (result.kind === 'error') throw result.error
  }

  /**
   * Persist the main-window geometry without touching update preferences.
   *
   * The document keeps the two consumers apart: this write replaces the root `window` field and
   * leaves `updates` (including invalid or unknown entries) untouched, while `saveUpdates` does
   * the reverse. Like every versioned write, it migrates an unversioned document first, so a
   * legacy nightly channel resets to stable here as well.
   * @param state - Geometry that already passed `window-state` validation.
   * @returns After atomic replacement and lock release; otherwise throws DesktopSettingsFileError.
   */
  async saveWindow(state: DesktopWindowState): Promise<void> {
    const result = await this.mutate({ kind: 'save-window', window: state })
    if (result.kind === 'error') throw result.error
  }

  private async mutate(request:
  | { kind: 'initialize'; defaultChannel: 'stable' | 'develop' }
  | { kind: 'save'; updates: Partial<DesktopUpdatePreferences> }
  | { kind: 'save-attention'; attention: DesktopAttentionPreferences }
  | { kind: 'save-window'; window: DesktopWindowState }): Promise<DesktopSettingsRead> {
    let effect: 'unchanged' | 'unknown' | 'written' = 'unchanged'
    try {
      await mkdir(dirname(this.path), { recursive: true, mode: 0o700 })
      return await withFileLock(this.path, async () => {
        const current = await this.read()
        if (current.kind === 'error') throw current.error
        if (request.kind === 'initialize') {
          if (current.kind === 'ready') {
            if (!needsInitialization(current)) return current
            const document = current.document.version === DESKTOP_SETTINGS_VERSION
              ? current.document : migrateLegacyDocument(current.document)
            const next = current.fields.channel.kind === 'absent'
              ? { ...document, updates: { ...document.updates, channel: request.defaultChannel } }
              : document
            const raw = `${JSON.stringify(next, null, 2)}\n`
            effect = 'unknown'
            await writeFileAtomic(this.path, raw, { mode: 0o600 })
            effect = 'written'
            return this.inspect(next)
          }
          const next = { version: DESKTOP_SETTINGS_VERSION, updates: { allowTestAuthPopupWindow: false, channel: request.defaultChannel } }
          const raw = `${JSON.stringify(next, null, 2)}\n`
          effect = 'unknown'
          try { await writeFile(this.path, raw, { flag: 'wx', mode: 0o600 }) } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
            effect = 'unchanged'
            return this.read()
          }
          effect = 'written'
          return this.inspect(next)
        }
        const previous = current.kind === 'ready' ? current.document : {}
        const document = previous.version === DESKTOP_SETTINGS_VERSION ? previous : migrateLegacyDocument(previous)
        let next: DesktopSettingsDocument
        if (request.kind === 'save-window') {
          next = { ...document, version: DESKTOP_SETTINGS_VERSION, window: { ...request.window } }
        } else if (request.kind === 'save-attention') {
          next = { ...document, version: DESKTOP_SETTINGS_VERSION, attention: { ...document.attention, ...request.attention } }
        } else {
          next = { ...document, version: DESKTOP_SETTINGS_VERSION, updates: { ...document.updates, ...request.updates } }
        }
        const raw = `${JSON.stringify(next, null, 2)}\n`
        effect = 'unknown'
        await writeFileAtomic(this.path, raw, { mode: 0o600 })
        effect = 'written'
        return this.inspect(next)
      })
    } catch (error) {
      if (error instanceof DesktopSettingsFileError) throw error
      throw new DesktopSettingsFileError({ kind: 'write', operation: request.kind, effect }, this.path, { cause: error })
    }
  }
}
