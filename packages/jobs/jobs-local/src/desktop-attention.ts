/**
 * Desktop attention notice over the Host's Node IPC channel. The wire message carries only a
 * category, never job identifiers, output, or user data.
 */

/** Attention categories the Desktop main process recognizes. */
export type DesktopAttentionKind =
  | 'approval'
  | 'ask-user'
  | 'reminder'
  | 'message'
  | 'job-done'
  | 'goal-done'
  | 'team-done'
  | 'report'
  | 'session-done'

/**
 * Notify the Desktop main process that the user's attention is needed. Runs only inside an IPC
 * child; CLI and test processes have no channel and continue unchanged.
 * @param kind - The category the Desktop main process should surface.
 */
export function sendDesktopAttention(kind: DesktopAttentionKind): void {
  if (!process.connected || process.send === undefined) return
  try {
    process.send({ type: 'attention', kind })
  } catch (_ipcError: unknown) {
    // Attention is an optional reminder; a failing IPC channel must not affect job settlement.
  }
}
