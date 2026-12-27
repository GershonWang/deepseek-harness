/** Linux 宿主应用桥的单元测试：通道识别、桌面条目读取、匹配与宿主启动参数。 */
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createLaunchEnvironmentSnapshot } from '@deepseek-ai/dsh-launch-environment'
import { afterEach, describe, expect, it } from 'vitest'
import {
  LinuxHostApplicationBridge,
  linuxHostChannelOf,
  linuxHostXdgDataDirectories,
  matchHostDesktopApplication,
  readHostDesktopApplications,
  stripDesktopFieldCodes,
  type LinuxHostProcess,
  type LinuxHostSpawn,
} from '../src/linux-host.ts'

const signal = new AbortController().signal
const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function tempDirectory(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'native-linux-host-'))
  roots.push(root)
  return root
}

async function desktopFile(root: string, path: string, body: string): Promise<string> {
  const file = join(root, path)
  await mkdir(join(file, '..'), { recursive: true })
  await writeFile(file, `[Desktop Entry]\nType=Application\n${body}\n`)
  return file
}

class FakeProcess implements LinuxHostProcess {
  readonly exitListeners: Array<(code: number | null, signal: NodeJS.Signals | null) => void> = []
  readonly errorListeners: Array<(error: Error) => void> = []
  unrefCalled = false

  once(event: 'exit', listener: (code: number | null, signal: NodeJS.Signals | null) => void): this
  once(event: 'error', listener: (error: Error) => void): this
  once(
    event: 'exit' | 'error',
    listener: ((code: number | null, signal: NodeJS.Signals | null) => void) | ((error: Error) => void),
  ): this {
    if (event === 'exit') this.exitListeners.push(listener as (code: number | null, signal: NodeJS.Signals | null) => void)
    else this.errorListeners.push(listener as (error: Error) => void)
    return this
  }

  unref(): void {
    this.unrefCalled = true
  }

  exit(code: number | null, exitSignal: NodeJS.Signals | null = null): void {
    for (const listener of this.exitListeners) listener(code, exitSignal)
  }
}

function spawnCapture(): { child: FakeProcess; spawn: LinuxHostSpawn; calls: Array<{ command: string; args: readonly string[] }> } {
  const child = new FakeProcess()
  const calls: Array<{ command: string; args: readonly string[] }> = []
  const spawn: LinuxHostSpawn = (command, args) => {
    calls.push({ command, args })
    return child
  }
  return { child, spawn, calls }
}

describe('Linux host application bridge', () => {
  it('reads only a complete inherited host-escape declaration', () => {
    const environment = createLaunchEnvironmentSnapshot([
      { source: 'process', values: { DSH_HOST_ROOTFS: '/run/host/rootfs', DSH_HOST_LAUNCH: 'systemd-run' } },
    ])
    expect(linuxHostChannelOf(environment)).toEqual({ rootfs: '/run/host/rootfs', launcher: 'systemd-run' })
    expect(linuxHostChannelOf(createLaunchEnvironmentSnapshot([
      { source: 'project-env', values: { DSH_HOST_ROOTFS: '/run/host/rootfs', DSH_HOST_LAUNCH: 'systemd-run' } },
    ]))).toBeUndefined()
    expect(linuxHostChannelOf(createLaunchEnvironmentSnapshot([
      { source: 'process', values: { DSH_HOST_ROOTFS: 'relative', DSH_HOST_LAUNCH: 'systemd-run' } },
    ]))).toBeUndefined()
    expect(linuxHostChannelOf(createLaunchEnvironmentSnapshot([
      { source: 'process', values: { DSH_HOST_ROOTFS: '/run/host/rootfs', DSH_HOST_LAUNCH: 'flatpak-spawn' } },
    ]))).toBeUndefined()
  })

  it('reads host and user desktop entries in precedence order', async () => {
    const root = await tempDirectory()
    const hostShare = join(root, 'rootfs', 'usr', 'share')
    const userShare = join(root, 'home', '.local', 'share')
    await desktopFile(hostShare, 'applications/google-chrome.desktop', [
      'Name=Google Chrome', 'Name[zh_CN]=谷歌浏览器', 'Exec=/usr/bin/google-chrome-stable %U',
    ].join('\n'))
    await desktopFile(hostShare, 'applications/nested/app.desktop', [
      'Name=Nested App', 'Exec=/usr/bin/nested %F',
    ].join('\n'))
    await desktopFile(hostShare, 'applications/hidden.desktop', [
      'Name=Hidden App', 'Exec=/usr/bin/hidden', 'NoDisplay=true',
    ].join('\n'))
    await desktopFile(userShare, 'applications/google-chrome.desktop', [
      'Name=Google Chrome', 'Exec=bash -c \'cd /tmp && exec /usr/bin/google-chrome-stable %U\'',
    ].join('\n'))

    const apps = await readHostDesktopApplications([userShare, hostShare])
    expect(apps.map(app => app.id)).toEqual(['google-chrome', 'nested-app'])
    expect(apps.find(app => app.id === 'google-chrome')).toEqual({
      id: 'google-chrome',
      name: 'Google Chrome',
      names: ['Google Chrome'],
      launchPath: "bash -c 'cd /tmp && exec /usr/bin/google-chrome-stable '",
      exec: "bash -c 'cd /tmp && exec /usr/bin/google-chrome-stable %U'",
    })
    expect(apps.find(app => app.id === 'nested-app')?.launchPath).toBe('/usr/bin/nested')
    expect(stripDesktopFieldCodes('/usr/bin/app %U --title=%c %%')).toBe('/usr/bin/app  --title= %')
  })

  it('matches names, desktop ids, and round-tripped launch paths like Cua Driver', () => {
    const apps = [
      { id: 'google-chrome', name: 'Google Chrome', names: ['Google Chrome', '谷歌浏览器'],
        launchPath: '/usr/bin/google-chrome-stable', exec: '/usr/bin/google-chrome-stable %U' },
      { id: 'nested-app', name: 'Nested App', names: ['Nested App'], launchPath: '/usr/bin/nested',
        exec: '/usr/bin/nested %F' },
    ]
    expect(matchHostDesktopApplication(apps, { name: 'Google Chrome' })).toBe(apps[0])
    expect(matchHostDesktopApplication(apps, { name: '谷歌浏览器' })).toBe(apps[0])
    expect(matchHostDesktopApplication(apps, { name: 'google-chrome-stable' })).toBe(apps[0])
    expect(matchHostDesktopApplication(apps, { bundle_id: 'google-chrome' })).toBe(apps[0])
    expect(matchHostDesktopApplication(apps, { launch_path: '/usr/bin/google-chrome-stable' })).toBe(apps[0])
    expect(matchHostDesktopApplication(apps, { launch_path: '/opt/unknown/app' })).toBeUndefined()
    expect(matchHostDesktopApplication(apps, { name: 'Chrome' })).toBe(apps[0])
    expect(matchHostDesktopApplication(apps, { name: 'Unknown App' })).toBeUndefined()
    expect(matchHostDesktopApplication(apps, { name: 'Google Chrome', urls: ['https://example.com'] })).toBe(apps[0])
  })

  it('temporarily adds host XDG data directories and serializes list calls', async () => {
    const root = await tempDirectory()
    const environment: NodeJS.ProcessEnv = {
      HOME: root,
      XDG_DATA_DIRS: '/usr/local/share:/usr/share',
    }
    const bridge = new LinuxHostApplicationBridge({ rootfs: join(root, 'rootfs'), launcher: 'systemd-run' }, {
      watchMs: 5,
      environment,
    })
    const observed: string[] = []
    const first = bridge.withHostApplications(async () => {
      observed.push(environment.XDG_DATA_DIRS ?? '')
      await new Promise(resolve => setTimeout(resolve, 20))
      return 'first'
    })
    const second = bridge.withHostApplications(async () => {
      observed.push(environment.XDG_DATA_DIRS ?? '')
      return 'second'
    })
    await expect(Promise.all([first, second])).resolves.toEqual(['first', 'second'])
    expect(environment.XDG_DATA_DIRS).toBe('/usr/local/share:/usr/share')
    expect(linuxHostXdgDataDirectories({ rootfs: join(root, 'rootfs'), launcher: 'systemd-run' }, environment.XDG_DATA_DIRS))
      .toEqual([
        join(root, 'rootfs', 'usr', 'local', 'share'),
        join(root, 'rootfs', 'usr', 'share'),
        join(root, 'rootfs', 'var', 'lib', 'linglong', 'entries', 'share'),
        '/usr/local/share', '/usr/share',
      ])
    expect(observed[0]).toContain(join(root, 'rootfs', 'usr', 'share'))
    expect(observed[1]).toContain(join(root, 'rootfs', 'usr', 'share'))
  })

  it('launches a matched host application through the host user manager', async () => {
    const root = await tempDirectory()
    const home = join(root, 'home')
    await desktopFile(join(root, 'rootfs', 'usr', 'share'), 'applications/google-chrome.desktop', [
      'Name=Google Chrome', 'Exec=/usr/bin/google-chrome-stable %U',
    ].join('\n'))
    const { child, spawn, calls } = spawnCapture()
    const bridge = new LinuxHostApplicationBridge({ rootfs: join(root, 'rootfs'), launcher: 'systemd-run' }, {
      watchMs: 5,
      environment: { HOME: home },
      spawn,
    })
    await expect(bridge.launch({ name: 'Google Chrome', urls: ['https://github.com/deepseek-ai/deepseek-harness/tags'] }, signal))
      .resolves.toMatchObject({
        content: [{ type: 'text', text: 'Launched Google Chrome on the host desktop.' }],
        structuredContent: { bundle_id: 'google-chrome', name: 'Google Chrome', running: true },
      })
    expect(calls).toHaveLength(1)
    expect(calls[0]?.command).toBe('systemd-run')
    expect(calls[0]?.args).toEqual(expect.arrayContaining(['--wait', '/bin/sh', '-c', 'exec "$0" "$@"']))
    expect(calls[0]?.args).toEqual(expect.arrayContaining([
      '/bin/sh', '-c', 'exec /usr/bin/google-chrome-stable "$@"', 'dsh-cua',
      'https://github.com/deepseek-ai/deepseek-harness/tags',
    ]))
    expect(child.unrefCalled).toBe(true)
  })

  it('opens URL-only launches on the host and reports an early launcher failure', async () => {
    const root = await tempDirectory()
    const { spawn, calls } = spawnCapture()
    const bridge = new LinuxHostApplicationBridge({ rootfs: join(root, 'rootfs'), launcher: 'systemd-run' }, {
      watchMs: 5,
      environment: { HOME: join(root, 'home') },
      spawn,
    })
    await expect(bridge.launch({ urls: ['https://example.com'] }, signal)).resolves.toMatchObject({
      structuredContent: { name: 'URL', urls: ['https://example.com'] },
    })
    expect(calls[0]?.args).toEqual(expect.arrayContaining(['/bin/sh', '-c', 'exec xdg-open "$@"', 'dsh-cua', 'https://example.com']))

    const failed = spawnCapture()
    const failingSpawn: LinuxHostSpawn = (command, args) => {
      queueMicrotask(() => { failed.child.exit(127) })
      return failed.spawn(command, args, { detached: true, stdio: 'ignore' })
    }
    const failedBridge = new LinuxHostApplicationBridge({ rootfs: join(root, 'rootfs'), launcher: 'systemd-run' }, {
      watchMs: 50,
      environment: { HOME: join(root, 'home') },
      spawn: failingSpawn,
    })
    await expect(failedBridge.launch({ urls: ['https://example.com'] }, signal)).rejects.toMatchObject({
      name: 'CuaDriverError',
      code: 'CUA_DRIVER_FAILED',
    })
  })

  it('does not claim host scheduling for a missing app or malformed startup command', async () => {
    const root = await tempDirectory()
    const { spawn, calls } = spawnCapture()
    const bridge = new LinuxHostApplicationBridge({ rootfs: join(root, 'rootfs'), launcher: 'systemd-run' }, {
      watchMs: 5,
      environment: { HOME: join(root, 'home') },
      spawn,
    })
    await expect(bridge.launch({ name: 'Unknown App' }, signal)).resolves.toBeUndefined()
    await expect(bridge.launch({ name: 'Unknown App', urls: ['https://example.com'] }, signal)).resolves.toBeUndefined()
    await expect(bridge.launch({}, signal)).resolves.toBeUndefined()
    expect(calls).toHaveLength(0)
  })
})
