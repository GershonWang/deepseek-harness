import { expect, it } from 'vitest'
import {
  DEFAULT_WINDOW_SIZE,
  MINIMUM_WINDOW_SIZE,
  captureWindowState,
  parseWindowState,
  restorePlacement,
  type DesktopWindowState,
  type WindowWorkArea,
} from '../src/window-state.ts'

const primary: WindowWorkArea = { x: 0, y: 0, width: 1920, height: 1040 }
/** 主屏左侧的副屏使用负坐标，这正是「不能把负坐标当成未记录」的原因。 */
const leftOfPrimary: WindowWorkArea = { x: -2560, y: 0, width: 2560, height: 1400 }

function saved(overrides: Partial<DesktopWindowState> = {}): DesktopWindowState {
  return { width: 1000, height: 700, x: 100, y: 80, maximized: false, ...overrides }
}

it.each([
  ['a complete record', saved(), saved()],
  ['the maximum sizes', saved({ width: 100_000, height: 100_000 }), saved({ width: 100_000, height: 100_000 })],
  ['a maximized record', saved({ maximized: true }), saved({ maximized: true })],
])('parses %s', (_name, raw, expected) => {
  expect(parseWindowState(raw)).toEqual(expected)
})

// 表里混有类型错误的取值，列成 unknown 才能表达「文件里可能出现的任意内容」。
const invalid: Array<[string, unknown]> = [
  ['a missing field', { width: 1000, height: 700, x: 0, maximized: false }],
  ['a string dimension', { ...saved(), width: '1000' }],
  ['a fractional dimension', { ...saved(), width: 1000.5 }],
  ['a width below the minimum', { ...saved(), width: MINIMUM_WINDOW_SIZE.width - 1 }],
  ['a height below the minimum', { ...saved(), height: MINIMUM_WINDOW_SIZE.height - 1 }],
  ['a non-boolean maximized flag', { ...saved(), maximized: 'yes' }],
  ['an unknown root value', null],
  ['a truncated document', {}],
]

it.each(invalid)('rejects %s instead of restoring nonsense', (_name, raw) => {
  expect(parseWindowState(raw)).toBeUndefined()
})

it('drops fields the schema does not know about', () => {
  expect(parseWindowState({ ...saved(), future: { docked: true } })).toEqual(saved())
})

it('keeps the default size when nothing was ever saved', () => {
  expect(restorePlacement(undefined, [primary])).toBeUndefined()
  expect(DEFAULT_WINDOW_SIZE).toEqual({ width: 1280, height: 820 })
})

it('keeps the default size when the display list is empty', () => {
  expect(restorePlacement(saved(), [])).toBeUndefined()
})

it('restores a rectangle that is still inside the display', () => {
  expect(restorePlacement(saved(), [primary])).toEqual({
    bounds: { width: 1000, height: 700, x: 100, y: 80 },
    maximized: false,
  })
})

it('restores a negative position on a display left of the primary one', () => {
  expect(restorePlacement(saved({ x: -2500, y: 200 }), [primary, leftOfPrimary])).toEqual({
    bounds: { width: 1000, height: 700, x: -2500, y: 200 },
    maximized: false,
  })
})

it('clamps a rectangle that hangs off the right and bottom edges back inside', () => {
  expect(restorePlacement(saved({ x: 1500, y: 900 }), [primary])).toEqual({
    bounds: { width: 1000, height: 700, x: 920, y: 340 },
    maximized: false,
  })
})

it('shrinks a rectangle that is larger than the current display', () => {
  expect(restorePlacement(saved({ width: 3000, height: 2000, x: 0, y: 0 }), [primary])).toEqual({
    bounds: { width: 1920, height: 1040, x: 0, y: 0 },
    maximized: false,
  })
})

it('clamps a rectangle below the minimum size up to the minimum', () => {
  expect(restorePlacement(saved({ width: 10, height: 10 }), [primary])).toEqual({
    bounds: { width: 520, height: 600, x: 100, y: 80 },
    maximized: false,
  })
})

it.each([
  // 副屏被拔掉：整块矩形都在不存在的屏幕范围内。
  ['the display was removed', saved({ x: 3000, y: 100 })],
  // 只剩几十像素压在主屏边缘，用户实际上够不到窗口。
  ['only a sliver stays visible', saved({ x: 1880, y: 100 })],
])('keeps the saved size but lets the system place the window when %s', (_name, value) => {
  expect(restorePlacement(value, [primary])).toEqual({
    bounds: { width: 1000, height: 700 },
    maximized: false,
  })
})

it('prefers a display that can hold the saved rectangle instead of one it overflows', () => {
  const narrow: WindowWorkArea = { x: 1920, y: 0, width: 800, height: 600 }
  // 保存的矩形同时压在两块屏上，但只有主屏装得下：应回到主屏并被夹回工作区，
  // 而不是选窄屏后被裁掉可见部分。
  expect(restorePlacement(saved({ x: 1500, y: 100, width: 1000, height: 700 }), [primary, narrow])).toEqual({
    bounds: { width: 1000, height: 700, x: 920, y: 100 },
    maximized: false,
  })
})

it('passes the maximized flag through with the restore rectangle', () => {
  expect(restorePlacement(saved({ maximized: true }), [primary])).toEqual({
    bounds: { width: 1000, height: 700, x: 100, y: 80 },
    maximized: true,
  })
})

function fakeWindow(
  bounds: WindowWorkArea,
  flags: { maximized?: boolean; minimized?: boolean; fullScreen?: boolean } = {},
) {
  return {
    getNormalBounds: () => bounds,
    isMaximized: () => flags.maximized ?? false,
    isMinimized: () => flags.minimized ?? false,
    isFullScreen: () => flags.fullScreen ?? false,
  }
}

it('captures the restore rectangle, including while the window is maximized', () => {
  expect(captureWindowState(fakeWindow({ x: 10, y: 20, width: 1000, height: 700 }))).toEqual({
    width: 1000, height: 700, x: 10, y: 20, maximized: false,
  })
  expect(captureWindowState(fakeWindow({ x: 10, y: 20, width: 1000, height: 700 }, { maximized: true }))).toEqual({
    width: 1000, height: 700, x: 10, y: 20, maximized: true,
  })
})

it.each([
  ['minimized', { minimized: true }],
  ['fullscreen', { fullScreen: true }],
])('does not overwrite the record while the window is %s', (_name, flags) => {
  expect(captureWindowState(fakeWindow({ x: 0, y: 0, width: 1000, height: 700 }, flags))).toBeUndefined()
})

it.each([
  ['a window that has not been laid out yet', { x: 0, y: 0, width: 0, height: 0 }],
  ['a rectangle below the minimum size', { x: 0, y: 0, width: 400, height: 500 }],
  ['a non-finite coordinate', { x: Number.NaN, y: 0, width: 1000, height: 700 }],
])('does not persist %s', (_name, bounds) => {
  expect(captureWindowState(fakeWindow(bounds))).toBeUndefined()
})
