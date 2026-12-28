/** Linux Cua Driver 实验性 Wayland 后端的环境开关。 */

/** Cua Driver 原生库读取的 Wayland 后端开关变量名。 */
export const WAYLAND_BACKEND_ENV = 'CUA_DRIVER_RS_ENABLE_WAYLAND'

/**
 * 为显式选择 Wayland 后端的进程写入 Cua Driver 的原生环境变量。
 *
 * 原生库在创建运行时前读取该变量；调用方负责只在用户明确开启时调用，
 * 关闭配置时不删除外部已经设置的值。
 * @param env - 目标环境对象；默认当前进程环境。
 */
export function enableWaylandBackend(env: NodeJS.ProcessEnv = process.env): void {
  env[WAYLAND_BACKEND_ENV] = '1'
}
