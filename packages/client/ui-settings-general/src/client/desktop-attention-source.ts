/** One shell-owned reminder-switch subscription shared by every Settings row. */
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { DesktopAttentionBridge, DesktopAttentionKey, DesktopAttentionPreferences } from '../types.ts'

/** Actual shell switches, optimistic selection and transient save failure. */
export interface DesktopAttentionSnapshot {
  preferences?: DesktopAttentionPreferences
  failed: boolean
  pending?: { readonly key: DesktopAttentionKey; readonly enabled: boolean } | undefined
}

/** Client observation; no configuration file is read here. */
export class DesktopAttentionSource {
  /** Stable observation shared by every mounted reminder row. */
  readonly store = createSnapshotStore<DesktopAttentionSnapshot>({ failed: false })
  private live = true
  private received = false
  private readonly unsubscribe: () => void

  /** @param bridge - Isolated shell API, present only in Desktop. */
  constructor(private readonly bridge: DesktopAttentionBridge) {
    this.unsubscribe = bridge.subscribe((preferences) => {
      if (!this.live) return
      this.received = true
      this.receive(preferences)
    })
    void bridge.get().then((preferences) => {
      if (this.live && !this.received) this.receive(preferences)
    }, () => {
      if (this.live && !this.received) this.store.set({ ...this.store.getSnapshot(), failed: true })
    })
  }

  private receive(preferences: DesktopAttentionPreferences): void {
    this.store.set({ ...this.store.getSnapshot(), preferences, failed: false })
  }

  /**
   * Show the requested switch until the shell reports the saved value.
   * @param key - Category to change.
   * @param enabled - Requested switch value.
   * @returns After persistence succeeds or fails.
   */
  async set(key: DesktopAttentionKey, enabled: boolean): Promise<void> {
    if (!this.live || this.store.getSnapshot().pending !== undefined) return
    this.store.set({ ...this.store.getSnapshot(), pending: { key, enabled }, failed: false })
    let result: DesktopAttentionPreferences | undefined
    try {
      result = await this.bridge.set(key, enabled)
    } catch (_error) {
      // An IPC failure has no reliable user-facing detail or confirmed new switch.
    }
    this.store.set({ ...this.store.getSnapshot(), ...(result === undefined ? {} : { preferences: result }),
      pending: undefined, failed: result === undefined })
  }

  /** Detach the shell subscription and ignore late IPC responses. */
  dispose(): void { this.live = false; this.unsubscribe() }
}
