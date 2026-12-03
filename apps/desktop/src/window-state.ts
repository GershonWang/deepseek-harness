/**
 * 主窗口几何的校验、放置策略与采样。
 *
 * 几何与更新偏好共用 `desktop/settings.json`，但在这里独立解析：那个文件承诺各字段独立
 * 失败，所以一个损坏的坐标既不能让更新通道一起停摆，也不能让应用启动失败。
 *
 * 本模块唯一的复杂点是「放置」：保存的矩形可能来自已经拔掉的显示器、分辨率降低后的屏幕，
 * 或旧的默认尺寸。恢复时必须保证窗口仍然可见，否则用户会得到一个看不见也点不着的窗口。
 * 这里刻意不 import electron：放置与采样只依赖结构化参数，纯函数可以直接单测。
 */
import { z } from 'zod'

/** 上次退出时的主窗口几何；x/y 只在仍与某块显示器有足够可见重叠时才恢复。 */
export interface DesktopWindowState {
  readonly width: number
  readonly height: number
  readonly x: number
  readonly y: number
  readonly maximized: boolean
}

/** 显示器工作区矩形；与 Electron `Display.workArea` 结构一致，可直接传入。 */
export interface WindowWorkArea {
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** 恢复出的放置方案；`bounds` 不带 x/y 时交给窗口系统决定位置，即保持原有居中行为。 */
export interface WindowPlacement {
  readonly bounds: { readonly width: number; readonly height: number; readonly x?: number; readonly y?: number }
  readonly maximized: boolean
}

/** 首次启动或几何不可恢复时的主窗口尺寸，与引入记忆功能前的默认窗口一致。 */
export const DEFAULT_WINDOW_SIZE = { width: 1280, height: 820 } as const

/**
 * 主窗口最小尺寸；创建窗口的选项、恢复时的裁剪与欢迎流程的最小尺寸共用这一组数字，
 * 避免三处各写一份后发生漂移。
 */
export const MINIMUM_WINDOW_SIZE = { width: 520, height: 600 } as const

/**
 * 判定保存矩形「仍然可见」所需的最小重叠。
 *
 * 只要有一两个像素压在屏内就算可见会让窗口几乎完全落在屏幕外，用户实际上够不到它；
 * 这个下界保证恢复后的窗口至少露出一块能拖动的区域。
 */
const MINIMUM_VISIBLE_OVERLAP = { width: 120, height: 80 } as const

const windowStateSchema = z.object({
  width: z.number().int().min(MINIMUM_WINDOW_SIZE.width).max(100_000),
  height: z.number().int().min(MINIMUM_WINDOW_SIZE.height).max(100_000),
  x: z.number().int().min(-100_000).max(100_000),
  y: z.number().int().min(-100_000).max(100_000),
  maximized: z.boolean(),
})

/**
 * 解析根文档里的 `window` 字段。
 *
 * 结果为 `undefined` 时调用方按默认尺寸启动：从未保存过、字段被外部改成非法值，
 * 或旧版本写下的不完整记录都走同一条路径，不需要额外迁移。
 * @param raw - 文档根上的原始字段，未经验证。
 * @returns 验证通过的几何，或 `undefined` 表示没有可用的保存值。
 */
export function parseWindowState(raw: unknown): DesktopWindowState | undefined {
  const result = windowStateSchema.safeParse(raw)
  return result.success ? result.data : undefined
}

/**
 * 保存的几何是否仍有一块可见区域落在该显示器内。
 * @param area - 显示器工作区。
 * @param rect - 保存的窗口矩形。
 * @returns 重叠宽高，任一为负时按 0 处理。
 */
function overlap(area: WindowWorkArea, rect: WindowWorkArea): { width: number; height: number } {
  return {
    width: Math.max(0, Math.min(area.x + area.width, rect.x + rect.width) - Math.max(area.x, rect.x)),
    height: Math.max(0, Math.min(area.y + area.height, rect.y + rect.height) - Math.max(area.y, rect.y)),
  }
}

/**
 * 把保存的几何投影到当前显示器布局。
 *
 * 规则按优先级排列：先按最小尺寸与最大显示器裁剪宽高（屏幕变小后不能开得比屏幕还大），
 * 再挑一块足够大且与保存矩形有可见重叠的屏幕放置；没有这样的屏幕时保留用户选的尺寸、
 * 丢弃坐标，交给窗口系统居中。最大化状态原样透传，调用方在显示前还原。
 * @param saved - 解析出的上次几何；`undefined` 表示首次启动或记录不可用。
 * @param displays - 当前显示器工作区；应传 `screen.getAllDisplays().map(d => d.workArea)`。
 * @returns 放置方案，或 `undefined` 表示使用默认尺寸。
 */
export function restorePlacement(
  saved: DesktopWindowState | undefined,
  displays: readonly WindowWorkArea[],
): WindowPlacement | undefined {
  if (saved === undefined || displays.length === 0) return undefined
  const largest = displays.reduce((a, b) => (b.width * b.height > a.width * a.height ? b : a))
  const width = Math.min(Math.max(saved.width, MINIMUM_WINDOW_SIZE.width), largest.width)
  const height = Math.min(Math.max(saved.height, MINIMUM_WINDOW_SIZE.height), largest.height)
  const savedRect: WindowWorkArea = { x: saved.x, y: saved.y, width, height }
  const target = displays.find((area) => {
    if (area.width < width || area.height < height) return false
    const visible = overlap(area, savedRect)
    return visible.width >= MINIMUM_VISIBLE_OVERLAP.width && visible.height >= MINIMUM_VISIBLE_OVERLAP.height
  })
  if (target === undefined) {
    // 保存的显示器不在了（拔掉副屏、切换分辨率）：保留尺寸比保留位置更有价值，
    // 位置由窗口系统居中，至少保证用户看得见。
    return { bounds: { width, height }, maximized: saved.maximized }
  }
  return {
    bounds: {
      width,
      height,
      // 夹紧到工作区内：保存时窗口贴着屏幕边缘，任务栏或分辨率变化后仍应完整可见。
      x: Math.min(Math.max(saved.x, target.x), target.x + target.width - width),
      y: Math.min(Math.max(saved.y, target.y), target.y + target.height - height),
    },
    maximized: saved.maximized,
  }
}

/**
 * 采样窗口当前的几何用于持久化。
 *
 * 最小化与全屏返回 `undefined`：这两态下平台给出的读数与用户摆放的位置无关，写回会破坏
 * 上一次有效记录。最大化则要采样——`getNormalBounds()` 返回的正是还原矩形，与 Wails 版
 * 每秒记录「还原基准」是同一个目的，只是 Electron 原生提供，不需要轮询。
 * @param window - 主窗口，只需四个几何方法。
 * @returns 可持久化的几何，或 `undefined` 表示本次不应覆盖已有记录。
 */
export function captureWindowState(window: {
  getNormalBounds(): WindowWorkArea
  isMaximized(): boolean
  isMinimized(): boolean
  isFullScreen(): boolean
}): DesktopWindowState | undefined {
  if (window.isMinimized() || window.isFullScreen()) return undefined
  const bounds = window.getNormalBounds()
  const values = [bounds.x, bounds.y, bounds.width, bounds.height]
  if (!values.every(Number.isFinite)) return undefined
  const width = Math.round(bounds.width)
  const height = Math.round(bounds.height)
  if (width < MINIMUM_WINDOW_SIZE.width || height < MINIMUM_WINDOW_SIZE.height) return undefined
  return {
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width,
    height,
    maximized: window.isMaximized(),
  }
}
