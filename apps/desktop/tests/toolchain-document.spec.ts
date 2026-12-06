// @vitest-environment jsdom
import { JSDOM } from 'jsdom'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { parseToolIndex, toolsLayout } from '../src/toolchain/catalog.ts'
import { composeToolchainView, type ToolchainMessages } from '../src/toolchain-view.ts'
import type { ToolchainProgressView, ToolchainView } from '../src/toolchain-contract.ts'

/**
 * The toolchain document as the user actually runs it.
 *
 * `toolchain.js` is a plain script served to a sandboxed renderer, so nothing
 * type-checks its state handling; the failures it shipped with — a card frozen on its
 * progress bar after a failed or cancelled install, with no way back to the install
 * button — are invisible to every spec that only exercises `src/`. jsdom runs the real
 * document against a scripted bridge, so those transitions are asserted on the DOM the
 * user sees.
 */

const here = dirname(fileURLToPath(import.meta.url))
const pagePath = resolve(here, '../renderer/toolchain.html')
const pageUrl = pathToFileURL(pagePath).href

const messages: ToolchainMessages = {
  title: '工具链市场', searchPlaceholder: '搜索工具…', refresh: '刷新索引', refreshing: '正在刷新…',
  categoriesLabel: '分类', allCategories: '全部', noMatches: '没有匹配的工具。', empty: '当前没有可用的工具。',
  summary: '已安装 {installed} / {total}', install: '安装', installing: '正在安装…', cancel: '取消',
  uninstall: '卸载', switchVersion: '切换版本', update: '更新', installedTag: '已安装',
  bundledTag: '随包', version: '版本', category: '分类', commands: '命令',
  bundled: '内置工具链', bundledShow: '查看内置清单', bundledHint: '随应用交付。',
  deactivate: '切回随包版本', bundledActive: '随包', inactive: '已停用', phaseDownloading: '下载中',
  phaseVerifying: '校验中', phaseExtracting: '解压中', sourceRemote: '索引已更新',
  sourceCache: '使用缓存的索引', sourceBuiltin: '使用内置索引（离线）', noticeOffline: '无法刷新索引。',
  refreshFailed: '无法刷新索引，请检查网络后重试。', installFailed: '安装失败，请检查网络后重试。',
  installBusy: '另一个工具正在安装，请等待它完成。',
  loadFailed: '无法加载工具链目录，请关闭窗口后重新打开。', confirmUninstall: '确认卸载',
}

/** How the scripted installer settles. */
type InstallBehavior = 'success' | 'fail' | 'cancel' | 'hang'

/** Test handle over one loaded document. */
interface DocumentHarness {
  readonly window: JSDOM['window']
  /** Make the next install settle in the given way. */
  behave(behavior: InstallBehavior): void
  /** Make a specific tool id refuse to start, like the main process does while busy. */
  busyFor(id: string): void
  /** Make the next refresh fail. */
  failRefresh(): void
  /** Push one progress report into the document. */
  progress(report: ToolchainProgressView): void
  /** Element text for a card, or an empty string when the card is absent. */
  cardText(name: string): string
  /** Click the button with this label inside the named card. */
  click(name: string, label: string): void
  /** The version selector inside the named card. */
  select(name: string): HTMLSelectElement
  /** Every install the document asked the bridge to run. */
  installCalls(): ReadonlyArray<{ id: string; version: string }>
  /** 文档请求桥接执行过的每一次卸载。 */
  uninstallCalls(): ReadonlyArray<{ id: string; version: string }>
  /** Let pending promise callbacks and timeouts run. */
  settle(): Promise<void>
}

const roots: string[] = []

/** @returns a temporary tools root removed after the test. */
function temporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-tc-doc-'))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** Compose a view over a small catalog, optionally with versions already on disk. */
async function composeFixture(installed: ReadonlyArray<{ id: string; version: string }> = []): Promise<ToolchainView> {
  const index = parseToolIndex({
    version: 1,
    tools: [
      {
        id: 'go', name: 'Go', category: 'lang', description: 'Go 编程语言工具链', provides: ['go'],
        versions: [{ version: '1.27.1', url: 'https://e.test/go.tar.gz', sha256: 'a'.repeat(64), size: 1024 }],
      },
      {
        id: 'maven', name: 'Maven', category: 'build', description: 'Java 项目构建与依赖管理', provides: ['mvn'],
        versions: [{ version: '3.9.16', url: 'https://e.test/maven.tar.gz', sha256: 'b'.repeat(64), size: 2048 }],
      },
      {
        id: 'python', name: 'Python 3.12', category: 'lang', description: 'CPython 独立构建', provides: ['python3'],
        // Two feature lines, so the card offers a version selector.
        versions: [
          { version: '3.14.7', url: 'https://e.test/py314.tar.gz', sha256: 'c'.repeat(64), size: 4096, major: '3.14' },
          { version: '3.13.9', url: 'https://e.test/py313.tar.gz', sha256: 'd'.repeat(64), size: 4096, major: '3.13' },
        ],
      },
    ],
  })
  const layout = toolsLayout(temporaryRoot())
  for (const entry of installed) {
    mkdirSync(layout.versionDir(entry.id, entry.version), { recursive: true })
    mkdirSync(join(layout.root, 'current'), { recursive: true })
    symlinkSync(layout.versionDir(entry.id, entry.version), layout.currentLink(entry.id))
  }
  return await composeToolchainView({
    index, layout, messages, locale: 'zh', source: 'remote', offline: false,
  })
}

/** Load the real document against a scripted bridge. */
async function openDocument(installed: ReadonlyArray<{ id: string; version: string }> = []): Promise<DocumentHarness> {
  const view = await composeFixture(installed)
  let behavior: InstallBehavior = 'hang'
  let refreshFails = false
  const busy = new Set<string>()
  const progressHandlers: Array<(report: ToolchainProgressView) => void> = []
  const installs: Array<{ id: string; version: string }> = []
  const uninstalls: Array<{ id: string; version: string }> = []
  let cancelAction: (() => void) | undefined

  const bridge = {
    status: async () => view,
    subscribe: () => undefined,
    onProgress: (handler: (report: ToolchainProgressView) => void) => { progressHandlers.push(handler) },
    install: async (id: string, version: string): Promise<void> => {
      installs.push({ id, version })
      if (busy.has(id)) throw new Error('desktop toolchain: an install is running')
      if (behavior === 'hang') await new Promise<void>(() => undefined)
      if (behavior === 'fail') throw new Error('toolchain: download failed with 404')
      if (behavior === 'cancel') {
        await new Promise<void>((resolveCancel) => { cancelAction = resolveCancel })
        throw new Error('toolchain: install cancelled')
      }
    },
    cancel: async () => { cancelAction?.() },
    uninstall: async (id: string, version: string) => { uninstalls.push({ id, version }) },
    activate: async () => undefined,
    deactivate: async () => undefined,
    refresh: async () => {
      if (refreshFails) throw new Error('toolchain: index refresh failed')
    },
  }

  const dom = await JSDOM.fromFile(pagePath, {
    runScripts: 'dangerously',
    resources: 'usable',
    url: pageUrl,
    beforeParse(window) {
      // jsdom implements no media queries; the document only reads the dark flag.
      Reflect.set(window, 'matchMedia', () => ({
        matches: false, addEventListener: () => undefined, removeEventListener: () => undefined,
      }))
      Reflect.set(window, 'dshToolchain', bridge)
    },
  })
  await new Promise<void>(resolveLoad => dom.window.addEventListener('load', () => resolveLoad()))
  const settle = async () => { await new Promise(resolveTick => setTimeout(resolveTick, 0)) }

  return {
    window: dom.window,
    behave: (next) => { behavior = next },
    busyFor: (id) => { busy.add(id) },
    failRefresh: () => { refreshFails = true },
    progress: (report) => { for (const handler of progressHandlers) handler(report) },
    cardText: (name) => {
      const card = [...dom.window.document.querySelectorAll('.card')]
        .find(candidate => candidate.querySelector('.card-name')?.textContent === name)
      return card?.textContent ?? ''
    },
    select: (name) => {
      const card = [...dom.window.document.querySelectorAll('.card')]
        .find(candidate => candidate.querySelector('.card-name')?.textContent === name)
      return card?.querySelector('.card-select') as HTMLSelectElement
    },
    installCalls: () => installs,
    uninstallCalls: () => uninstalls,
    click: (name, label) => {
      const card = [...dom.window.document.querySelectorAll('.card')]
        .find(candidate => candidate.querySelector('.card-name')?.textContent === name)
      const button = [...(card?.querySelectorAll('button') ?? [])]
        .find(candidate => candidate.textContent === label)
      ;(button as HTMLButtonElement | undefined)?.click()
    },
    settle,
  }
}

/** Progress report for a tool, defaulting to a determinate download. */
function report(id: string, percent: number): ToolchainProgressView {
  return { id, phase: '下载中', percent, determinate: true, transferred: '30 MB / 71 MB', cancellable: true }
}

describe('toolchain document', () => {
  it('returns the install button after a failed install and keeps the reason visible', async () => {
    const harness = await openDocument()
    harness.behave('fail')
    harness.click('Maven', '安装')
    harness.progress(report('maven', 42))
    await harness.settle()
    await harness.settle()

    const text = harness.cardText('Maven')
    // The card must not stay on a frozen progress bar: that leaves no way to retry.
    expect(text).not.toContain('下载中')
    expect(harness.window.document.querySelectorAll('.progress')).toHaveLength(0)
    expect(text).toContain('安装')
    expect(text).not.toContain('取消')
    // A localized sentence replaces the raw transport message, which stays in the tooltip.
    expect(text).toContain('安装失败，请检查网络后重试。')
    expect(text).not.toContain('toolchain:')
    const error = harness.window.document.querySelector('.card-error')
    expect(error?.getAttribute('title')).toContain('404')
    // The failure is announced, not only painted.
    expect(error?.getAttribute('role')).toBe('alert')
  })

  it('treats a cancellation as the user ending the install, not as a failure', async () => {
    const harness = await openDocument()
    harness.behave('cancel')
    harness.click('Maven', '安装')
    harness.progress(report('maven', 20))
    await harness.settle()
    harness.click('Maven', '取消')
    await harness.settle()
    await harness.settle()

    const text = harness.cardText('Maven')
    expect(text).toContain('安装')
    expect(text).not.toContain('取消')
    expect(text).not.toContain('cancelled')
    expect(text).not.toContain('失败')
  })

  it('never asks the bridge for a second install while one runs', async () => {
    const harness = await openDocument()
    harness.behave('hang')
    harness.click('Go', '安装')
    harness.progress(report('go', 30))
    await harness.settle()
    // The button belongs to a card the running install locked, so the click is inert.
    harness.click('Maven', '安装')
    await harness.settle()
    await harness.settle()

    expect(harness.installCalls().map(call => call.id)).toEqual(['go'])
    expect(harness.cardText('Go')).toContain('下载中')
    expect(harness.cardText('Maven')).not.toContain('正在安装，请等待')
  })

  it('keeps the chosen version line across a re-render and installs that one', async () => {
    const harness = await openDocument()
    harness.behave('hang')
    const selector = harness.select('Python 3.12')
    selector.value = '3.13.9'
    selector.dispatchEvent(new harness.window.Event('change', { bubbles: true }))

    // Any redraw used to rebuild the select and silently fall back to the first line.
    const search = harness.window.document.getElementById('search') as HTMLInputElement
    search.value = 'python'
    search.dispatchEvent(new harness.window.Event('input', { bubbles: true }))
    await harness.settle()

    expect(harness.select('Python 3.12').value).toBe('3.13.9')
    harness.click('Python 3.12', '安装')
    await harness.settle()
    // The install must request the line the user picked, not the catalog default.
    expect(harness.installCalls().at(-1)).toEqual({ id: 'python', version: '3.13.9' })
  })

  it('finds a tool by the command it would install', async () => {
    const harness = await openDocument()
    const search = harness.window.document.getElementById('search') as HTMLInputElement
    const cardNames = () => [...harness.window.document.querySelectorAll('.card-name')]
      .map(node => node.textContent)

    search.value = 'mvn'
    search.dispatchEvent(new harness.window.Event('input', { bubbles: true }))
    await harness.settle()
    // The card names the command; searching for it must find the tool that provides it.
    expect(cardNames()).toEqual(['Maven'])
    // 文档每次加载都会渲染这个容器，取不到说明文档根本没有画出来。
    expect(harness.window.document.getElementById('empty')!.hidden).toBe(true)

    search.value = 'python3'
    search.dispatchEvent(new harness.window.Event('input', { bubbles: true }))
    await harness.settle()
    expect(cardNames()).toEqual(['Python 3.12'])
  })

  it('reports a failed index refresh instead of looking successful', async () => {
    const harness = await openDocument()
    harness.failRefresh()
    const refresh = harness.window.document.getElementById('refresh') as HTMLButtonElement
    refresh.click()
    await harness.settle()
    await harness.settle()

    const notice = harness.window.document.getElementById('notice') as HTMLElement
    expect(notice.hidden).toBe(false)
    expect(notice.textContent).toContain('无法刷新索引')
    // The control is usable again so the user can retry.
    expect(refresh.disabled).toBe(false)
  })

  it('locks the other cards while an install is running', async () => {
    const harness = await openDocument()
    harness.behave('hang')
    harness.click('Maven', '安装')
    harness.progress(report('maven', 30))
    await harness.settle()

    const buttonsOf = (name: string) => {
      const card = [...harness.window.document.querySelectorAll('.card')]
        .find(candidate => candidate.querySelector('.card-name')?.textContent === name)
      return [...(card?.querySelectorAll('button') ?? [])]
    }
    // Another card cannot start an install the main process would only refuse.
    expect(buttonsOf('Go').every(button => button.disabled)).toBe(true)
    // The running card keeps its cancel control usable.
    const cancel = buttonsOf('Maven').find(button => button.textContent === '取消')
    expect(cancel?.disabled).toBe(false)
  })

  it('releases the other cards once the install settles', async () => {
    const harness = await openDocument()
    harness.behave('fail')
    harness.click('Maven', '安装')
    harness.progress(report('maven', 30))
    await harness.settle()
    await harness.settle()
    const card = [...harness.window.document.querySelectorAll('.card')]
      .find(candidate => candidate.querySelector('.card-name')?.textContent === 'Go')
    const buttons = [...(card?.querySelectorAll('button') ?? [])]
    expect(buttons.some(button => button.disabled)).toBe(false)
  })

  it('exposes the structure assistive technology needs', async () => {
    const harness = await openDocument()
    const document = harness.window.document

    // One landmark per document; the empty state is a plain container.
    expect(document.querySelectorAll('main')).toHaveLength(1)
    // The search field keeps an explicit name: placeholders are not names everywhere.
    expect(document.getElementById('search')?.getAttribute('aria-label')).toBe('搜索工具…')
    // Category filters state whether they are in effect instead of posing as tabs
    // without a tabpanel.
    const filters = [...document.querySelectorAll('.tab')]
    expect(filters.length).toBeGreaterThan(1)
    expect(filters.every(filter => filter.hasAttribute('aria-pressed'))).toBe(true)
    expect(filters.some(filter => filter.getAttribute('aria-pressed') === 'true')).toBe(true)
    // Card titles are headings, so a screen reader can jump between tools.
    expect(document.querySelectorAll('h3.card-name').length).toBeGreaterThan(0)

    harness.behave('hang')
    harness.click('Maven', '安装')
    harness.progress(report('maven', 42))
    await harness.settle()
    const bar = document.querySelector('.progress-track')
    expect(bar?.getAttribute('role')).toBe('progressbar')
    expect(bar?.getAttribute('aria-valuenow')).toBe('42')
  })

  it('asks for a second click before uninstalling', async () => {
    const harness = await openDocument([{ id: 'go', version: '1.27.1' }])
    harness.click('Go', '卸载')
    await harness.settle()
    // 第一次点击只表达意图：卸载要把整个工具重新下载一遍。
    expect(harness.uninstallCalls()).toHaveLength(0)
    expect(harness.cardText('Go')).toContain('确认卸载')

    harness.click('Go', '确认卸载')
    await harness.settle()
    expect(harness.uninstallCalls()).toEqual([{ id: 'go', version: '1.27.1' }])
  })

  it('sizes the progress fill from the percentage it reports', async () => {
    const harness = await openDocument()
    harness.behave('hang')
    harness.click('Maven', '安装')
    harness.progress(report('maven', 42))
    await harness.settle()

    const fill = harness.window.document.querySelector('.progress-fill')
    // The bar must move with the number: a fixed full-width fill reports 42% while
    // looking finished.
    expect(fill?.getAttribute('style')).toContain('width: 42%')
    expect(harness.cardText('Maven')).toContain('42%')
  })
})
