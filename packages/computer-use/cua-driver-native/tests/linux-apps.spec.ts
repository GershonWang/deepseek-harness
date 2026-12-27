/** Linux 应用身份解析的单元测试：进程、窗口、启动目标与快照令牌。 */
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { CuaApplicationId } from '@deepseek-ai/dsh-cua'
import { brandString } from '@deepseek-ai/dsh-brand'
import { afterEach, describe, expect, it } from 'vitest'
import { LinuxAppResolver } from '../src/linux-apps.ts'

const signal = new AbortController().signal
const digest = (source: string) => brandString<CuaApplicationId>(createHash('sha256').update(source).digest('hex'))

let root: string | undefined

afterEach(async () => {
  if (root !== undefined) await rm(root, { recursive: true, force: true })
  root = undefined
})

async function procFixture(): Promise<string> {
  root = await mkdtemp(join(tmpdir(), 'native-linux-apps-'))
  await mkdir(join(root, '100'))
  await symlink('/opt/apps/demo/demo', join(root, '100', 'exe'))
  await writeFile(join(root, '100', 'comm'), 'demo\n')
  await mkdir(join(root, '200'))
  await writeFile(join(root, '200', 'cmdline'), '/usr/bin/fallback\0--flag\0')
  await writeFile(join(root, '200', 'comm'), 'fallback\n')
  return root
}

describe('LinuxAppResolver', () => {
  it('maps a pid to a stable executable identity and caches window discovery', async () => {
    const procRoot = await procFixture()
    const calls: string[] = []
    const resolver = new LinuxAppResolver({
      procRoot,
      callTool: async (name) => {
        calls.push(name)
        return { structuredContent: { windows: [{ window_id: 7, pid: 100, app_name: 'Demo App' }] } }
      },
    })
    const first = await resolver.resolvePid(100, signal)
    expect(first).toEqual({
      id: digest('linux:exe:/opt/apps/demo/demo'),
      name: 'Demo App',
      executablePath: '/opt/apps/demo/demo',
    })
    await resolver.resolvePid(100, signal)
    expect(calls).toEqual(['list_windows'])
  })

  it('falls back to cmdline, comm, and finally the pid for unknown processes', async () => {
    const procRoot = await procFixture()
    const resolver = new LinuxAppResolver({
      procRoot,
      callTool: async () => ({ structuredContent: { windows: [] } }),
    })
    await expect(resolver.resolvePid(200, signal)).resolves.toEqual({
      id: digest('linux:exe:/usr/bin/fallback'), name: 'fallback', executablePath: '/usr/bin/fallback',
    })
    await expect(resolver.resolvePid(300, signal)).resolves.toEqual({
      id: digest('linux:pid:300'), name: 'PID 300',
    })
  })

  it('keeps pid resolution usable when window discovery fails', async () => {
    const procRoot = await procFixture()
    const resolver = new LinuxAppResolver({
      procRoot,
      callTool: async () => { throw new Error('list_windows unavailable') },
    })
    await expect(resolver.resolvePid(100, signal)).resolves.toMatchObject({
      id: digest('linux:exe:/opt/apps/demo/demo'), name: 'demo',
    })
  })

  it('resolves window and pid targets, refreshing a stale window cache once', async () => {
    const procRoot = await procFixture()
    let windows = [{ window_id: 7, pid: 100, app_name: 'Demo App' }]
    const resolver = new LinuxAppResolver({
      procRoot,
      callTool: async () => ({ structuredContent: { windows } }),
    })
    await expect(resolver.resolveTarget({ window_id: 7 }, signal)).resolves.toEqual({
      app: { id: digest('linux:exe:/opt/apps/demo/demo'), name: 'Demo App', executablePath: '/opt/apps/demo/demo' },
      pid: 100,
      windowId: '7',
    })
    windows = [{ window_id: 8, pid: 100, app_name: 'Renamed App' }]
    await expect(resolver.resolveWindow('8', signal)).resolves.toMatchObject({
      pid: 100, app: { name: 'Renamed App' },
    })
    await expect(resolver.resolveWindow('999', signal)).resolves.toBeUndefined()
  })

  it('treats desktop scope and desktop targets as desktop operations', async () => {
    const resolver = new LinuxAppResolver({ procRoot: await procFixture(), callTool: async () => ({}) })
    await expect(resolver.resolveTarget({ scope: 'desktop', pid: 100 }, signal)).resolves.toEqual({ desktop: true })
    await expect(resolver.resolveTarget({ target: { kind: 'desktop', display_id: 'primary' } }, signal)).resolves.toEqual({ desktop: true })
    await expect(resolver.resolveTarget({}, signal)).resolves.toBeUndefined()
  })

  it('maps snapshot ids and element tokens back to the application that produced them', async () => {
    const procRoot = await procFixture()
    const resolver = new LinuxAppResolver({
      procRoot,
      callTool: async () => ({ structuredContent: { windows: [{ window_id: 7, pid: 100, app_name: 'Demo App' }] } }),
    })
    const identity = {
      id: digest('linux:exe:/opt/apps/demo/demo'), name: 'Demo App', executablePath: '/opt/apps/demo/demo',
    }
    resolver.recordSnapshot(identity, {
      structuredContent: {
        snapshot_id: 'snapshot-1',
        elements: [{ element_token: 'token-1' }, { element_token: 'token-2' }, { label: 'no token' }],
      },
    })
    await expect(resolver.resolveTarget({ element_token: 'token-2' }, signal)).resolves.toMatchObject({ app: identity })
    await expect(resolver.resolveTarget({ snapshot_id: 'snapshot-1' }, signal)).resolves.toMatchObject({ app: identity })
    await expect(resolver.resolveTarget({ element_token: 'missing' }, signal)).resolves.toBeUndefined()
  })

  it('resolves launch targets from installed apps, paths, names, and URL-only launches', async () => {
    const resolver = new LinuxAppResolver({
      procRoot: await procFixture(),
      callTool: async () => ({ structuredContent: { apps: [
        { name: 'Demo', bundle_id: 'demo', launch_path: '/usr/bin/demo' },
      ] } }),
    })
    await expect(resolver.resolveLaunch({ bundle_id: 'demo' }, signal)).resolves.toEqual({
      id: digest('linux:desktop:demo'), name: 'Demo', executablePath: '/usr/bin/demo',
    })
    await expect(resolver.resolveLaunch({ name: 'Unknown App' }, signal)).resolves.toEqual({
      id: digest('linux:desktop:Unknown App'), name: 'Unknown App',
    })
    await expect(resolver.resolveLaunch({ launch_path: '/opt/apps/manual/manual' }, signal)).resolves.toEqual({
      id: digest('linux:desktop:/opt/apps/manual/manual'), name: 'manual', executablePath: '/opt/apps/manual/manual',
    })
    await expect(resolver.resolveLaunch({
      name: 'Demo', urls: ['https://example.com'],
    }, signal)).resolves.toEqual({
      id: digest('linux:desktop:demo'), name: 'Demo', executablePath: '/usr/bin/demo',
    })
    await expect(resolver.resolveLaunch({ urls: ['https://example.com'] }, signal)).resolves.toBeUndefined()
    await expect(resolver.resolveLaunch({}, signal)).resolves.toBeUndefined()
  })
})
