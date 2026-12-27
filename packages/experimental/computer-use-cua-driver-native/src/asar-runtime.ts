/**
 * Electron asar 打包下 Cua Driver 原生库的路径修正。
 *
 * Electron 把 JS 包放进 app.asar，而 `.so` / `.dylib` / `.dll` / `.node` 由
 * electron-builder 解包到 app.asar.unpacked。`@trycua/cua-driver` 用
 * `createRequire(...).resolve('<平台包>/package.json')` 定位平台包，再把该目录拼成
 * 原生库路径交给 dlopen；解析结果仍是 app.asar 内的虚拟路径，dlopen 无法打开。
 * 这里只在导入该 SDK 期间，把平台包 package.json 的解析结果重定向到
 * app.asar.unpacked 下的同名目录（原生二进制都在那里），其余解析保持不变。
 *
 * @module @deepseek-ai/dsh-experimental-computer-use-cua-driver-native/asar-runtime
 */

import { existsSync } from 'node:fs'
import Module from 'node:module'
import { dirname, sep } from 'node:path'

/** Node 内部解析器上本模块需要临时替换的方法。 */
interface ModuleResolver {
  _resolveFilename?: (
    request: string,
    parent: NodeJS.Module | undefined,
    isMain?: boolean,
    options?: unknown,
  ) => string
}

/**
 * 把 app.asar 内的 Cua Driver 平台包 package.json 路径映射到 unpacked 目录。
 * @param resolved - Node 解析得到的 package.json 绝对路径。
 * @returns unpacked 路径；路径不在 asar 内或对应目录不存在时返回 undefined。
 */
export function unpackedCuaDriverPackageJson(resolved: string): string | undefined {
  const marker = `${sep}app.asar${sep}`
  if (!resolved.includes(marker)) return undefined
  const unpacked = resolved.replace(marker, `${sep}app.asar.unpacked${sep}`)
  return existsSync(dirname(unpacked)) ? unpacked : undefined
}

/**
 * 导入 `@trycua/cua-driver`，同时修正 Electron asar 下的平台包解析。
 *
 * 只在导入期间替换模块解析器；导入完成后原生路径已在 SDK 模块初始化时固定，
 * 随即便恢复原解析器。非 Electron asar 环境（源码运行、测试）不做任何改动。
 * @returns 已初始化的 Cua Driver 模块。
 */
export async function importCuaDriver(): Promise<typeof import('@trycua/cua-driver')> {
  const resolver = Module as typeof Module & ModuleResolver
  const original = resolver._resolveFilename
  if (original === undefined) return import('@trycua/cua-driver')

  const resolveFilename = function (
    this: unknown,
    request: string,
    parent: NodeJS.Module | undefined,
    isMain?: boolean,
    options?: unknown,
  ): string {
    const resolved = original.call(this, request, parent, isMain, options)
    if (!request.startsWith('@trycua/cua-driver-') || !request.endsWith('/package.json')) return resolved
    return unpackedCuaDriverPackageJson(resolved) ?? resolved
  }
  resolver._resolveFilename = resolveFilename
  try {
    return await import('@trycua/cua-driver')
  } finally {
    if (resolver._resolveFilename === resolveFilename) resolver._resolveFilename = original
  }
}
