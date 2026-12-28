import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LinuxAccessibilityActivation } from '../src/linux-at-spi.ts'
import { LinuxCuaRuntime } from '../src/linux-cua-runtime.ts'

const roots: string[] = []
const warnings = vi.spyOn(console, 'warn').mockImplementation(() => {})

afterEach(async () => {
  warnings.mockClear()
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function profile(patch: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-linux-cua-runtime-'))
  roots.push(root)
  await writeFile(join(root, 'cordis.patch.yml'), patch)
  return root
}

function enabledPatch(enabled: boolean): string {
  return `- id: ui-cua\n  config:\n    enabled: ${enabled}\n`
}

interface Fixture {
  readonly root: string
  readonly events: string[]
  readonly appSet: ReturnType<typeof vi.fn<(enabled: boolean) => void>>
  readonly start: ReturnType<typeof vi.fn<(prefix: string, env: NodeJS.ProcessEnv) => Promise<LinuxAccessibilityActivation>>>
  readonly watchClosed: () => boolean
  readonly notify: () => void
  readonly runtime: LinuxCuaRuntime
}

async function fixture(initialEnabled: boolean): Promise<Fixture> {
  const root = await profile(enabledPatch(initialEnabled))
  const events: string[] = []
  let notify: (() => void) | undefined
  let closed = false
  const appSet = vi.fn<(enabled: boolean) => void>((enabled) => { events.push(`renderer:${String(enabled)}`) })
  const start = vi.fn<(prefix: string, env: NodeJS.ProcessEnv) => Promise<LinuxAccessibilityActivation>>(async () => {
    events.push('bus:start')
    return {
      async dispose(): Promise<void> {
        events.push('bus:stop')
      },
    }
  })
  const runtime = new LinuxCuaRuntime({
    profileDir: root,
    prefix: '/opt/apps/example/files',
    app: { setAccessibilitySupportEnabled: appSet },
    debounceMs: 1,
    watchProfile: (_profileDir, onChange) => {
      notify = onChange
      return () => { closed = true }
    },
    startAccessibility: start,
  })
  await runtime.start()
  return {
    root,
    events,
    appSet,
    start,
    watchClosed: () => closed,
    notify: () => { notify?.() },
    runtime,
  }
}

describe('Linux Computer use runtime toggling', () => {
  it('applies the initial enabled switch and exposes the renderer tree', async () => {
    const context = await fixture(true)
    try {
      expect(context.events).toEqual(['bus:start', 'renderer:true'])
      expect(context.appSet).toHaveBeenLastCalledWith(true)
      expect(context.start).toHaveBeenCalledTimes(1)
    } finally {
      await context.runtime.dispose()
    }
    expect(context.watchClosed()).toBe(true)
    expect(context.events).toEqual(['bus:start', 'renderer:true', 'bus:stop'])
  })

  it('keeps the renderer and bus off when the initial switch is disabled', async () => {
    const context = await fixture(false)
    try {
      expect(context.events).toEqual(['renderer:false'])
      expect(context.start).not.toHaveBeenCalled()
    } finally {
      await context.runtime.dispose()
    }
  })

  it('watches the profile patch file by default', async () => {
    const root = await profile(enabledPatch(false))
    const appSet = vi.fn<(enabled: boolean) => void>()
    const start = vi.fn<(prefix: string, env: NodeJS.ProcessEnv) => Promise<LinuxAccessibilityActivation>>(async () => ({
      async dispose(): Promise<void> {},
    }))
    const runtime = new LinuxCuaRuntime({
      profileDir: root,
      prefix: '/opt/apps/example/files',
      app: { setAccessibilitySupportEnabled: appSet },
      debounceMs: 5,
      startAccessibility: start,
    })
    try {
      await runtime.start()
      await writeFile(join(root, 'cordis.patch.yml'), enabledPatch(true))
      await vi.waitFor(() => {
        expect(start).toHaveBeenCalledTimes(1)
        expect(appSet).toHaveBeenLastCalledWith(true)
      }, { timeout: 5_000 })
    } finally {
      await runtime.dispose()
    }
  })

  it('enables and disables the whole desktop path without restarting', async () => {
    const context = await fixture(false)
    try {
      await writeFile(join(context.root, 'cordis.patch.yml'), enabledPatch(true))
      context.notify()
      await vi.waitFor(() => {
        expect(context.start).toHaveBeenCalledTimes(1)
        expect(context.appSet).toHaveBeenLastCalledWith(true)
      })
      expect(context.events).toEqual(['renderer:false', 'bus:start', 'renderer:true'])

      await writeFile(join(context.root, 'cordis.patch.yml'), enabledPatch(false))
      context.notify()
      await vi.waitFor(() => {
        expect(context.appSet).toHaveBeenLastCalledWith(false)
        expect(context.events).toContain('bus:stop')
      })
      expect(context.events).toEqual(['renderer:false', 'bus:start', 'renderer:true', 'renderer:false', 'bus:stop'])
    } finally {
      await context.runtime.dispose()
    }
  })

  it('ignores a transient unreadable patch and applies the next valid value', async () => {
    const context = await fixture(true)
    try {
      await writeFile(join(context.root, 'cordis.patch.yml'), '- id: [\n')
      context.notify()
      await new Promise(resolve => setTimeout(resolve, 10))
      expect(context.events).toEqual(['bus:start', 'renderer:true'])

      await writeFile(join(context.root, 'cordis.patch.yml'), enabledPatch(false))
      context.notify()
      await vi.waitFor(() => { expect(context.appSet).toHaveBeenLastCalledWith(false) })
      expect(context.events).toEqual(['bus:start', 'renderer:true', 'renderer:false', 'bus:stop'])
      expect(warnings).toHaveBeenCalled()
    } finally {
      await context.runtime.dispose()
    }
  })

  it('treats an initial unreadable patch as off', async () => {
    const root = await profile('- id: [\n')
    const appSet = vi.fn<(enabled: boolean) => void>()
    const start = vi.fn()
    const runtime = new LinuxCuaRuntime({
      profileDir: root,
      prefix: '/opt/apps/example/files',
      app: { setAccessibilitySupportEnabled: appSet },
      watchProfile: () => () => {},
      startAccessibility: start,
    })
    try {
      await runtime.start()
      expect(appSet).toHaveBeenLastCalledWith(false)
      expect(start).not.toHaveBeenCalled()
    } finally {
      await runtime.dispose()
    }
  })
})
