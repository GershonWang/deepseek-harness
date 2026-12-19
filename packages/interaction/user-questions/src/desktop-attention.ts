/**
 * Desktop attention notice over the Host's Node IPC channel. The wire message carries only a
 * category, never tool arguments or user data.
 */

import { appendFileSync } from 'node:fs'

/** Attention categories the Desktop main process recognizes. */
export type DesktopAttentionKind = 'approval' | 'ask-user' | 'reminder' | 'message'

/**
 * Notify the Desktop main process that the user's attention is needed. Runs only inside an IPC
 * child; CLI and test processes have no channel and continue unchanged.
 * @param kind - The category the Desktop main process should surface.
 */
export function sendDesktopAttention(kind: DesktopAttentionKind): void {
  const dbg = (msg: string): void => {
    try { appendFileSync('/tmp/dsh-attention-debug.log', `${new Date().toISOString()} pid=${process.pid} ${msg}\n`) } catch (_e) { /* debug must not affect business */ }
  }
  dbg(`HOST send kind=${kind} connected=${process.connected} hasSend=${process.send !== undefined}`)
  if (!process.connected || process.send === undefined) return
  try {
    process.send({ type: 'attention', kind }, (sendError) => {
      dbg(`HOST send cb kind=${kind} err=${sendError ? sendError.message : 'none'}`)
    })
  } catch (ipcError) {
    dbg(`HOST send throw kind=${kind} err=${ipcError instanceof Error ? ipcError.message : String(ipcError)}`)
  }
}
