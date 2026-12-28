/** Desktop attention notices from Session Controller: only top-level sessions report turn completion. */
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createLiveSession, mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type TypertGatewayService from '@deepseek-ai/dsh-api-gateway'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { createSessionTestController } from './test-remote.ts'

const attention = vi.hoisted(() => ({ send: vi.fn() }))
vi.mock('@deepseek-ai/dsh-desktop-attention', () => ({ sendDesktopAttention: attention.send }))

describe('Session Controller desktop attention', () => {
  it('reports session completion for the root session but not for a subagent session', async () => {
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await mountAgentLoopTestDependencies(ctx)
    await mountAgentLoopTestHarness(ctx)
    const gateway: Partial<TypertGatewayService> = { getPendingRemoteEvents: () => [] }
    ctx.provide('typertGateway', gateway as TypertGatewayService)
    await createSessionTestController(ctx, {
      defaultModelSelection: () => ({ provider: 'fixture', model: 'fixture-model' }),
      cwd: '/tmp',
    })
    const root = await createLiveSession(ctx, {
      id: brandString<SessionId>('attention-root'), meta: { cwd: '/workspace' },
    })
    const child = await createLiveSession(ctx, {
      id: brandString<SessionId>('attention-child'),
      meta: { cwd: '/workspace', parentSession: root.id, origin: 'subagent' },
    })
    const rootAgent = { id: root.id, session: root, status: 'idle', ctx } as Agent
    const childAgent = { id: child.id, session: child, status: 'idle', ctx } as Agent

    ctx.emit('agent/status', { agent: childAgent, status: 'running' })
    ctx.emit('agent/status', { agent: childAgent, status: 'idle' })
    ctx.emit('agent/status', { agent: rootAgent, status: 'running' })
    expect(attention.send).not.toHaveBeenCalledWith('session-done')

    ctx.emit('agent/status', { agent: rootAgent, status: 'idle' })
    expect(attention.send.mock.calls.filter(([kind]) => kind === 'session-done')).toHaveLength(1)
  })
})
