/**
 * 工具链窗口的安装守卫。
 *
 * 窗口可以关掉，安装却不一定在那一刻停下：中止信号先到，下载与解压各自收尾。守卫
 * 若在关窗时就把 `running` 清掉，重开窗口后能再起一个安装，两个安装会写同一份缓存
 * 与同一个目标目录。本文件断言守卫跟到安装真正 settle 为止。
 */

import { beforeEach, describe, expect, it, vi } from 'vitest'

/** BrowserWindow 的最小桩：只提供工具链窗口真正用到的方法。 */
function fakeWindow() {
  const listeners = new Map<string, (...args: never[]) => void>()
  const mainFrame = { url: 'dsh-app://shell/toolchain.html' }
  const window = {
    webContents: {
      isDestroyed: () => false,
      send: vi.fn(),
      setWindowOpenHandler: vi.fn(),
      on: vi.fn(),
      mainFrame,
    },
    loadURL: vi.fn(async () => undefined),
    isDestroyed: () => false,
    isMinimized: () => false,
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn(),
    destroy: vi.fn(),
    setTitle: vi.fn(),
    once: vi.fn(),
    on: vi.fn((event: string, handler: (...args: never[]) => void) => { listeners.set(event, handler) }),
    setMenuBarVisibility: vi.fn(),
  }
  return { window, listeners, mainFrame }
}

const created: ReturnType<typeof fakeWindow>[] = []
const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>()

vi.mock('electron', () => ({
  BrowserWindow: function constructWindow() {
    const fake = fakeWindow()
    created.push(fake)
    return fake.window
  },
  ipcMain: {
    handle: vi.fn((channel: string, handler: (event: unknown, ...args: unknown[]) => Promise<unknown>) => {
      handlers.set(channel, handler)
    }),
    removeHandler: vi.fn((channel: string) => { handlers.delete(channel) }),
  },
}))

const { DesktopToolchainWindow } = await import('../src/toolchain-window.ts')
const { resolveDesktopLocale } = await import('../src/locale.ts')

beforeEach(() => {
  created.length = 0
  handlers.clear()
})

/** 构造一个安装挂起直到 `release` 被调用的窗口。 */
function openWindow() {
  let release: (() => void) | undefined
  const install = vi.fn(async () => {
    await new Promise<void>((resolve) => { release = resolve })
  })
  const window = new DesktopToolchainWindow({
    preload: 'preload-toolchain.cjs',
    locale: () => resolveDesktopLocale('zh-CN'),
    view: async () => { throw new Error('not used here') },
    install,
    uninstall: async () => undefined,
    activate: async () => undefined,
    deactivate: async () => undefined,
    refresh: async () => undefined,
  })
  window.show()
  const fake = created.at(-1)
  if (fake === undefined) throw new Error('window was not created')
  // IPC 的归属校验要求事件来自本窗口的主框架。
  const event = { sender: fake.window.webContents, senderFrame: fake.mainFrame }
  return { window, fake, event, install, release: () => { release?.() } }
}

/** @returns the running install's promise. */
function startInstall(event: unknown): Promise<unknown> {
  const handler = handlers.get('dsh-toolchain:install')
  if (handler === undefined) throw new Error('install handler was not registered')
  return handler(event, 'go', '1.27.1')
}

describe('toolchain window install guard', () => {
  it('refuses a second install after the window was closed mid-install', async () => {
    const { window, fake, event, install, release } = openWindow()
    const running = startInstall(event)
    await vi.waitFor(() => { expect(install).toHaveBeenCalled() })

    // 关窗只发中止信号；安装此时还没 settle。
    fake.listeners.get('closed')?.()
    window.show()
    // 重开的窗口有新的文档来源，安装守卫要拦住它。
    const reopened = created.at(-1)
    if (reopened === undefined) throw new Error('window was not reopened')
    const reopenedEvent = { sender: reopened.window.webContents, senderFrame: reopened.mainFrame }
    await expect(startInstall(reopenedEvent)).rejects.toThrow(/an install is running/u)

    release()
    await running
    window.dispose()
  })

  it('accepts a new install once the previous one settles', async () => {
    const { window, event, install, release } = openWindow()
    const running = startInstall(event)
    await vi.waitFor(() => { expect(install).toHaveBeenCalled() })
    release()
    await running
    // 结算后守卫放开，下一次安装可以开始。
    const second = startInstall(event)
    await vi.waitFor(() => { expect(install).toHaveBeenCalledTimes(2) })
    release()
    await expect(second).resolves.toBeUndefined()
    window.dispose()
  })
})
