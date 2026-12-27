/** Linux 工具授权、系统输入门槛与 cuaAccess 远程方法集成测试。 */
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import ComputerUseRegistry from '@deepseek-ai/dsh-computer-use'
import type { CuaApplicationId, CuaOperationSubmitEvent } from '@deepseek-ai/dsh-cua'
import * as CuaUi from '@deepseek-ai/dsh-cua'
import type { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import Storage from '@deepseek-ai/dsh-storage'
import * as Domains from '@deepseek-ai/dsh-storage-domain'
import * as JsonStorage from '@deepseek-ai/dsh-storage-json'
import { executeToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import UserQuestions from '@deepseek-ai/dsh-user-questions'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as NativeProvider from '../src/index.ts'
import { fixture, resetFixture } from './fixtures/cua-driver.ts'

vi.mock('@trycua/cua-driver', async () => import('./fixtures/cua-driver.ts'))

const appId = brandString<CuaApplicationId>(createHash('sha256').update('linux:pid:2147483647').digest('hex'))

let root: string | undefined

interface SetupOptions {
  config?: Record<string, unknown>
  profile?: boolean
  cuaUi?: boolean
}

beforeEach(() => { resetFixture() })

afterEach(async () => {
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

async function setup(options: SetupOptions = {}) {
  const ctx = new Context()
  const cleanup: Array<() => Promise<void>> = [() => ctx.fiber.dispose()]
  if (options.profile === true) {
    root = await mkdtemp(join(tmpdir(), 'native-linux-access-'))
    const dir = join(root, 'profile')
    await mkdir(dir)
    ctx.provide('profileContext', { dir })
    await ctx.plugin(Storage)
    await ctx.plugin(JsonStorage, { root: join(root, 'storages') })
    await ctx.plugin(Domains, { backend: 'json' })
  }
  await ctx.plugin(ComputerUseRegistry)
  await mountAgentLoopTestDependencies(ctx)
  const harness = await mountAgentLoopTestHarness(ctx)
  await ctx.plugin(UserQuestions)
  const answers = {
    firstUse: 'Got it',
    app: 'Allow for this session',
    systemInput: 'Allow for this session',
  }
  const asked: string[] = []
  ctx.on('user-questions/request', async request => ({
    answers: request.questions.map((question) => {
      asked.push(question.id)
      const selected = question.id === 'cua-first-use' ? answers.firstUse
        : question.id === 'cua-system-input' ? answers.systemInput : answers.app
      return { id: question.id, selected: [selected] }
    }),
  }))
  if (options.cuaUi === true) await ctx.plugin(CuaUi, { blockSystemInput: false })
  const agent = await harness.create(brandString<SessionId>('native-linux-access-test'))
  const fiber = ctx.plugin(NativeProvider, options.config ?? {})
  await fiber
  let callSequence = 0
  const execute = (rawName: string, args: Record<string, unknown> = {}, runAs = agent) => executeToolFixture(ctx, {
    agent: runAs,
    name: `cua_driver_native__${rawName}`,
    callId: brandString<ToolCallId>(`native-access-${callSequence++}`),
    arguments: args,
    signal: new AbortController().signal,
  })
  return { ctx, agent, harness, fiber, execute, answers, asked, cleanup }
}

describe('Linux cuaAccess', () => {
  it('exposes cuaAccess and maps Linux permission status', async () => {
    const f = await setup()
    try {
      await expect(f.ctx.cuaAccess.systemStatus()).resolves.toEqual({
        platform: 'linux', x11: true, xsendEvent: true, atspi: true, wayland: false,
      })
      await expect(f.ctx.cuaAccess.requestPermission('accessibility', 'zh')).resolves.toEqual({
        platform: 'linux', x11: true, xsendEvent: true, atspi: true, wayland: false,
      })
      await expect(f.ctx.cuaAccess.openSettings('accessibility', 'zh')).resolves.toBeUndefined()
      await expect(f.ctx.cuaAccess.applications()).resolves.toEqual({
        allowedApps: [], blockedApps: [], persistentAvailable: false,
      })
      await expect(f.ctx.cuaAccess.applicationIcons()).resolves.toEqual({})
      expect(f.ctx.cuaAccess.systemInputConfiguration()).toEqual({ blocked: true, writable: false })
    } finally {
      for (const dispose of f.cleanup) await dispose()
    }
  })

  it('blocks desktop operations until system input is enabled and approved once per session', async () => {
    const blocked = await setup()
    const blockedResult = await blocked.execute('get_accessibility_tree')
    expect(blockedResult.error?.info).toMatchObject({ name: 'CuaDriverError', code: 'CUA_DRIVER_SYSTEM_INPUT_BLOCKED' })
    expect(fixture.calls).toEqual([])
    for (const dispose of blocked.cleanup) await dispose()

    resetFixture()
    const allowed = await setup({ config: { blockSystemInput: false, requireSystemInputApproval: true } })
    try {
      const first = await allowed.execute('get_accessibility_tree')
      expect(first.isError).toBe(false)
      expect(allowed.asked.filter(id => id === 'cua-system-input')).toHaveLength(1)
      const second = await allowed.execute('get_accessibility_tree')
      expect(second.isError).toBe(false)
      expect(allowed.asked.filter(id => id === 'cua-system-input')).toHaveLength(1)
      expect(fixture.calls.filter(call => call.name === 'get_accessibility_tree')).toHaveLength(2)
    } finally {
      for (const dispose of allowed.cleanup) await dispose()
    }
  })

  it('honors a denied system input approval and still requires approval without the configured bypass', async () => {
    const denied = await setup({ config: { blockSystemInput: false, requireSystemInputApproval: true } })
    denied.answers.systemInput = 'Deny'
    try {
      const result = await denied.execute('get_accessibility_tree')
      expect(result.error?.info).toMatchObject({ name: 'NativeError', code: 'SYSTEM_INPUT_DENIED' })
      expect(fixture.calls).toEqual([])
    } finally {
      for (const dispose of denied.cleanup) await dispose()
    }

    resetFixture()
    const bypassed = await setup({ config: { blockSystemInput: false, requireSystemInputApproval: false } })
    try {
      const result = await bypassed.execute('get_accessibility_tree')
      expect(result.isError).toBe(false)
      expect(bypassed.asked).toEqual([])
    } finally {
      for (const dispose of bypassed.cleanup) await dispose()
    }
  })

  it('uses the ui-cua system input preference for the desktop gate and cuaAccess status', async () => {
    const f = await setup({ cuaUi: true })
    try {
      expect(f.ctx.cuaAccess.systemInputConfiguration()).toEqual({ blocked: false, writable: false })
      const result = await f.execute('get_accessibility_tree')
      expect(result.isError).toBe(false)
      expect(f.asked).toContain('cua-first-use')
      expect(f.asked).toContain('cua-system-input')
    } finally {
      for (const dispose of f.cleanup) await dispose()
    }
  })

  it('denies an application, allows it after retryApproval, and reuses the session consent for element tokens', async () => {
    fixture.call = async (name, args) => {
      if (name === 'get_window_state') {
        return { content: [{ type: 'text', text: 'window' }], structuredContent: {
          window_id: 7, clicked: false, snapshot_id: 'snapshot-1', elements: [{ element_token: 'token-1' }],
        } }
      }
      if (name === 'click') fixture.clicked = true
      return { content: [{ type: 'text', text: `${name} ${JSON.stringify(args)}` }] }
    }
    const f = await setup()
    try {
      f.answers.app = 'Deny'
      const denied = await f.execute('get_window_state', { pid: 2147483647, window_id: 7 })
      expect(denied.error?.info).toMatchObject({ name: 'NativeError', code: 'APP_ACCESS_DENIED' })
      expect(fixture.calls.some(call => call.name === 'get_window_state')).toBe(false)

      await f.ctx.cuaAccess.retryApproval(appId)
      await expect(f.ctx.cuaAccess.applications()).resolves.toMatchObject({ blockedApps: [] })

      f.answers.app = 'Allow for this session'
      const allowed = await f.execute('get_window_state', { pid: 2147483647, window_id: 7 })
      expect(allowed.isError).toBe(false)
      expect(f.asked.filter(id => id === 'cua-app-access')).toHaveLength(2)

      const clicked = await f.execute('click', { element_token: 'token-1' })
      expect(clicked.isError).toBe(false)
      expect(f.asked.filter(id => id === 'cua-app-access')).toHaveLength(2)
      expect(fixture.calls).toContainEqual(expect.objectContaining({ name: 'click', args: { element_token: 'token-1' } }))
    } finally {
      for (const dispose of f.cleanup) await dispose()
    }
  })

  it('requires system input only for foreground application delivery', async () => {
    const f = await setup()
    try {
      const background = await f.execute('click', { pid: 2147483647, window_id: 7 })
      expect(background.isError).toBe(false)
      const foreground = await f.execute('click', { pid: 2147483647, window_id: 7, delivery_mode: 'foreground' })
      expect(foreground.error?.info).toMatchObject({ name: 'CuaDriverError', code: 'CUA_DRIVER_SYSTEM_INPUT_BLOCKED' })
      expect(fixture.calls.filter(call => call.name === 'click')).toHaveLength(1)
    } finally {
      for (const dispose of f.cleanup) await dispose()
    }
  })

  it('imports legacy allowed apps without prompting and reports the target in operation-submit events', async () => {
    const f = await setup({ config: { blockSystemInput: false, requireSystemInputApproval: false, allowedApps: [
      { id: appId, name: 'PID 2147483647' },
    ] } })
    const events: CuaOperationSubmitEvent[] = []
    f.ctx.on('cua/operation-submit', (event) => { events.push(event) })
    try {
      const result = await f.execute('click', {
        pid: 2147483647, window_id: 7, delivery_mode: 'foreground',
      })
      expect(result.isError).toBe(false)
      expect(f.asked).toEqual([])
      const event = events.find(item => item.method === 'click')
      expect(event).toMatchObject({
        sessionId: f.agent.id,
        method: 'click',
        target: { appId, appName: 'PID 2147483647', windowId: '7' },
        useSystemInput: true,
      })
      await expect(event?.finished).resolves.toEqual({})
    } finally {
      for (const dispose of f.cleanup) await dispose()
    }
  })

  it('persists always allow, revokes it, and always deny until retryApproval', async () => {
    const f = await setup({ profile: true, config: { blockSystemInput: false } })
    try {
      // 先以 Always allow 授权，确认长期授权持久化后可由权限页撤销。
      f.answers.app = 'Always allow'
      const allowed = await f.execute('get_window_state', { pid: 2147483647, window_id: 7 })
      expect(allowed.isError).toBe(false)
      await expect(f.ctx.cuaAccess.applications()).resolves.toMatchObject({
        allowedApps: [{ id: appId }], persistentAvailable: true,
      })
      await f.ctx.cuaAccess.revoke(appId)
      await expect(f.ctx.cuaAccess.applications()).resolves.toMatchObject({ allowedApps: [] })
      const other = await f.harness.create(brandString<SessionId>('native-linux-access-other'))
      f.answers.app = 'Always deny'
      const denied = await f.execute('get_window_state', { pid: 2147483647, window_id: 7 }, other)
      expect(denied.error?.info).toMatchObject({ code: 'APP_ACCESS_DENIED' })
      await expect(f.ctx.cuaAccess.applications()).resolves.toMatchObject({
        allowedApps: [], blockedApps: [{ id: appId }],
      })
      await f.ctx.cuaAccess.retryApproval(appId)
      await expect(f.ctx.cuaAccess.applications()).resolves.toMatchObject({ blockedApps: [] })
    } finally {
      for (const dispose of f.cleanup) await dispose()
    }
  })
})

describe('Linux Cua Driver operation events', () => {
  it('reports desktop observations without a target and resolves finished', async () => {
    const f = await setup({ config: { blockSystemInput: false, requireSystemInputApproval: false } })
    const events: CuaOperationSubmitEvent[] = []
    f.ctx.on('cua/operation-submit', (event) => { events.push(event) })
    try {
      const result = await f.execute('get_accessibility_tree')
      expect(result.isError).toBe(false)
      const event = events.find(item => item.method === 'getState')
      expect(event).toBeDefined()
      expect(event?.target).toBeUndefined()
      expect(event?.useSystemInput).toBeUndefined()
      await expect(event?.finished).resolves.toEqual({})
    } finally {
      for (const dispose of f.cleanup) await dispose()
    }
  })
})
