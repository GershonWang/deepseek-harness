import { describe, expect, it, vi } from 'vitest'
import { sendDesktopAttention, type DesktopAttentionKind, type DesktopAttentionTransport } from '../src/index.ts'

describe('sendDesktopAttention', () => {
  it('sends only the attention category over a connected channel', () => {
    const send = vi.fn((
      _message: { type: 'attention'; kind: DesktopAttentionKind },
      _callback: (error: Error | null) => void,
    ): boolean => true)
    sendDesktopAttention('approval', { connected: true, send })

    expect(send).toHaveBeenCalledOnce()
    expect(send.mock.calls[0]![0]).toEqual({ type: 'attention', kind: 'approval' })
    expect(() => { send.mock.calls[0]![1](new Error('write failed')) }).not.toThrow()
  })

  it('skips notice delivery when the process has no channel or the channel is closed', () => {
    const send = vi.fn((_message: { type: 'attention'; kind: DesktopAttentionKind }, _callback: (error: Error | null) => void): boolean => true)
    const transport: DesktopAttentionTransport = { connected: false, send }
    sendDesktopAttention('session-done', transport)
    sendDesktopAttention('session-done', { connected: true })
    sendDesktopAttention('session-done', { connected: true, send: undefined })

    expect(send).not.toHaveBeenCalled()
  })

  it('contains a channel failure so the triggering operation still succeeds', () => {
    const send = vi.fn((_message: { type: 'attention'; kind: DesktopAttentionKind }, _callback: (error: Error | null) => void): boolean => { throw new Error('channel closed') })
    expect(() => { sendDesktopAttention('job-done', { connected: true, send }) }).not.toThrow()
  })
})
