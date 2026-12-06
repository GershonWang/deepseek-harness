import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { parseToolIndex, toolsLayout } from '../src/toolchain/catalog.ts'
import { composeToolchainView, type ToolchainMessages } from '../src/toolchain-view.ts'

/**
 * The toolchain document reads a view composed in the main process.
 *
 * Nothing type-checks that document: it is a plain script served to a sandboxed
 * renderer, so a field spelled `view.labels.inactiveLabel` where the view only
 * carries `view.inactiveLabel` renders the literal text `undefined` and no test
 * notices. That is exactly how the 「已停用」tag stayed blank. This spec compares
 * every `view.…` path the document reads against a real composed view.
 */

const renderer = fileURLToPath(new URL('../renderer/toolchain.js', import.meta.url))
const roots: string[] = []

/** @returns a temporary tools root, removed after the test. */
function temporaryRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'dsh-tc-renderer-'))
  roots.push(root)
  return root
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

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

/** Paths the document reads from the view, as `a.b` strings. */
function referencedPaths(source: string): string[] {
  // Only two levels: three-level reads would be `tool`-scoped paths, never `view.…`.
  const paths = [...source.matchAll(/\bview\.([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)?)/gu)]
    .flatMap(match => (match[1] === undefined ? [] : [match[1]]))
  return [...new Set(paths)].sort()
}

/** @returns whether the path resolves to a defined value on the view. */
function resolves(view: unknown, path: string): boolean {
  let current: unknown = view
  for (const key of path.split('.')) {
    if (typeof current !== 'object' || current === null) return false
    const next = (current as Record<string, unknown>)[key]
    if (next === undefined) return false
    current = next
  }
  return true
}

describe('toolchain document view contract', () => {
  it('reads only fields the composed view actually provides', async () => {
    const root = temporaryRoot()
    const index = parseToolIndex({
      version: 1,
      tools: [{
        id: 'python', name: 'Python 3.12', category: 'lang', description: 'CPython', provides: ['python3'],
        versions: [{ version: '3.14.7', url: 'https://e.test/python.tar.gz', sha256: 'a'.repeat(64), size: 1024 }],
      }],
    })
    const view = await composeToolchainView({
      index, layout: toolsLayout(root), messages, locale: 'zh', source: 'remote', offline: false,
    })
    const source = readFileSync(renderer, 'utf8')
    const missing = referencedPaths(source).filter(path => !resolves(view, path))
    // A misspelled path renders the literal `undefined`; the browser reports nothing.
    expect(missing, 'toolchain.js reads view fields the view does not provide').toEqual([])
  })

  it('covers the state words that live beside `labels`, not inside it', async () => {
    const root = temporaryRoot()
    const index = parseToolIndex({ version: 1, tools: [] })
    const view = await composeToolchainView({
      index, layout: toolsLayout(root), messages, locale: 'zh', source: 'remote', offline: false,
    })
    // These three stay top-level on purpose; the document must read them from there.
    expect(view.inactiveLabel).toBe('已停用')
    expect(view.bundledActiveLabel).toBe('随包')
    expect(view.deactivateLabel).toBe('切回随包版本')
    expect('inactiveLabel' in view.labels).toBe(false)
  })

  it('never writes an inline style attribute, which the document CSP rejects', () => {
    const source = readFileSync(renderer, 'utf8')
    // `style-src 'self'` refuses both forms; the rejected declaration silently falls back
    // to the stylesheet value, which left every progress bar full. Widths go through
    // `element.style`, which the directive does not govern.
    expect(source).not.toMatch(/\bstyle:\s*`/u)
    expect(source).not.toMatch(/setAttribute\(\s*['"]style['"]/u)
  })
})
