/**
 * Computer use through the in-process Cua Driver native SDK and its own tools.
 * @module @deepseek-ai/dsh-cua-driver-native
 */

import type { Context } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import { brandString } from '@deepseek-ai/dsh-brand'
import { CuaConfigFields } from '@deepseek-ai/dsh-cua/config'
import type { ComputerUseProviderName } from '@deepseek-ai/dsh-computer-use/types'
import { launchEnvironmentOf } from '@deepseek-ai/dsh-launch-environment'
import { enableWaylandBackend } from './wayland.ts'
import { createMcpToolDefinition } from '@deepseek-ai/dsh-mcp-client'
import { z } from 'zod'
import type { CuaDriver as NativeDriver } from '@trycua/cua-driver'
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-computer-use'
import type {} from '@deepseek-ai/dsh-system-prompt'
import type {} from '@deepseek-ai/dsh-tools'
import { CuaDriverError } from './error.ts'
import { importCuaDriver } from './asar-runtime.ts'
import { LinuxCuaAccess, type LinuxCuaAccessConfig } from './linux-access.ts'
import { LinuxHostApplicationBridge, linuxHostChannelOf } from './linux-host.ts'

export { CuaDriverError, type CuaDriverErrorCode } from './error.ts'

/** Cordis plugin identity for the native Cua Driver provider. */
export const name = 'cua-driver-native'

/** Services required before the native runtime can publish tools. */
export const inject = ['computerUse', 'tools', 'systemPrompt', 'agents']

/** Linux Cua Driver 的授权、系统输入、画像与实验性后端配置。 */
export interface Config extends LinuxCuaAccessConfig {
  /** 玲珑宿主启动器的早期失败观察窗口，毫秒；无宿主逃逸通道时不生效。 */
  hostLaunchWatchMs: number
  /** 在 Linux Wayland 会话中启用实验性原生 Wayland 后端；仅支持窗口树与截图，鼠标键盘输入仍受平台限制。 */
  waylandBackend: boolean
}

/** 校验 CUA 工具授权、系统输入门槛与画像存储相关配置。 */
export const Config = Schema.object({
  blockSystemInput: CuaConfigFields.blockSystemInput,
  requireSystemInputApproval: CuaConfigFields.requireSystemInputApproval,
  approvalTimeoutMs: CuaConfigFields.approvalTimeoutMs,
  allowedApps: CuaConfigFields.allowedApps,
  timeoutMs: CuaConfigFields.timeoutMs,
  hostLaunchWatchMs: Schema.number().step(1).min(1).max(600_000).default(1000),
  waylandBackend: Schema.boolean().default(false),
}) satisfies Schema<Record<string, unknown>, Config>

const ToolCatalog = z.object({
  tools: z.array(z.object({
    name: z.string().min(1),
    description: z.string().optional(),
    inputSchema: z.record(z.string(), z.unknown()),
    outputSchema: z.unknown().optional(),
  })),
})

/** DeepSeek's function-name alphabet and maximum length are protocol constants. */
const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/u

const GUIDANCE = `Cua Driver native computer-use tools operate the host desktop. Discover the exact app and window, then get a fresh window snapshot before acting. Use element_token from that snapshot, or coordinates from its screenshot. A new snapshot of that window invalidates its earlier element tokens. Select either target or the legacy pid/window_id fields; do not combine them.

Prefer background delivery. A refusal does not authorize a foreground retry. Verify the requested outcome from fresh state after an action; a delivered click alone does not prove the outcome. After cancellation, inspect current state before retrying because completed input is not rolled back. Other sessions and applications may change the same desktop.

On Linux, an application tool asks for application access before reading or controlling that application; the first request in a Session shows a notice, then each application has its own decision. Desktop-scoped tools and foreground delivery require system mouse and keyboard input, which must be enabled in Computer Use settings and is approved per Session. Delegated subagents cannot use system input. A launch_app call that opens only URLs is a desktop operation.

On Linux, when this installation declares a host-escape channel, list_apps includes applications installed on the host and launch_app starts matching host applications on the host. Use list_apps and launch_app instead of checking the container filesystem for host programs.

On macOS, cursor-overlay operations may return facility_unavailable even when screenshots and input work.`

/**
 * Own one native runtime and expose its catalog through the MCP result adapter.
 * Startup failures roll back every registration. Unload removes tools, aborts
 * calls and image admission, awaits settlement and SDK shutdown, then releases computer use.
 * @param ctx - context providing the exclusive registration, Agent, and tool services.
 * @param config - validated authorization, system-input, and profile settings.
 * @returns after native import, runtime creation, and tool discovery complete.
 */
export async function apply(ctx: Context, config: Config): Promise<void> {
  if (process.platform === 'linux' && config.waylandBackend) enableWaylandBackend()
  const lifetime = new AbortController()
  const pending = new Set<Promise<unknown>>()
  let driver: NativeDriver | undefined
  const hostChannel = process.platform === 'linux' ? linuxHostChannelOf(launchEnvironmentOf(ctx)) : undefined
  const hostApplications = hostChannel === undefined ? undefined : new LinuxHostApplicationBridge(hostChannel, {
    watchMs: config.hostLaunchWatchMs,
  })
  const callRawDriverTool = async (name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown> => {
    if (driver === undefined) throw new CuaDriverError(`Cua Driver runtime is not available for tool "${name}"`, 'CUA_DRIVER_FAILED')
    signal.throwIfAborted()
    const result = await driver.callTool(name, JSON.stringify(args), { signal }).catch((error: unknown) => {
      signal.throwIfAborted()
      throw new CuaDriverError(error instanceof Error ? error.message : String(error), 'CUA_DRIVER_FAILED', { cause: error })
    })
    signal.throwIfAborted()
    try {
      return JSON.parse(result.rawJson) as unknown
    } catch (error) {
      throw new CuaDriverError(`Cua Driver tool "${name}" returned a result that is not JSON`, 'CUA_DRIVER_INVALID_RESULT', { cause: error })
    }
  }
  const callDriverTool = async (name: string, args: Record<string, unknown>, signal: AbortSignal): Promise<unknown> => {
    if (hostApplications !== undefined) {
      if (name === 'list_apps') {
        return hostApplications.withHostApplications(() => callRawDriverTool(name, args, signal))
      }
      if (name === 'launch_app') {
        const hostResult = await hostApplications.launch(args, signal)
        if (hostResult !== undefined) return hostResult
      }
    }
    return callRawDriverTool(name, args, signal)
  }
  const access = new LinuxCuaAccess(ctx, config, callDriverTool)
  // Cordis announces disposal before it awaits asynchronous plugin startup.
  ctx.on('internal/plugin', (fiber) => {
    if (fiber === ctx.fiber && fiber.uid === null) lifetime.abort()
  }, { global: true })
  let ready: Promise<void> = Promise.resolve()
  const dispose = ctx.effect(function* () {
    yield ctx.computerUse.register(brandString<ComputerUseProviderName>('cua-driver-native'))
    yield async () => {
      lifetime.abort()
      // apply() reports startup failure; teardown still owns its native handle.
      await ready.catch(() => {})
      await Promise.allSettled(pending)
      if (driver !== undefined) {
        await driver.shutdown()
        driver.uniffiDestroy()
      }
    }
    const child = ctx.plugin({
      name: 'computer-use-cua-driver-native-runtime',
      inject: ['tools', 'systemPrompt'],
      apply: mountRuntime,
    })
    yield child.dispose
    ready = Promise.resolve(child).then(() => {})
  }, 'computer-use-cua-driver-native.runtime')
  try {
    await ready
  } catch (error) {
    await dispose()
    throw error
  }

  /** The child owns tool registrations; the outer effect owns native teardown. */
  async function mountRuntime(inner: Context): Promise<void> {
    const { CuaDriver } = await importCuaDriver()
    lifetime.signal.throwIfAborted()
    // The generated constructor returns its class with an owned binding handle,
    // but declares only CuaDriverLike, which omits uniffiDestroy().
    const activeDriver = driver = CuaDriver.create(undefined) as NativeDriver
    const catalog = ToolCatalog.parse(JSON.parse(await activeDriver.listToolsJson({ signal: lifetime.signal })))
    lifetime.signal.throwIfAborted()
    const names = new Set<string>()
    for (const tool of catalog.tools) {
      const publicName = `cua_driver_native__${tool.name}`
      if (!TOOL_NAME.test(publicName)) {
        throw new Error(`Cua Driver tool "${tool.name}" exceeds the supported function-name format`)
      }
      if (names.has(publicName)) throw new Error(`Cua Driver listed tool "${tool.name}" more than once`)
      names.add(publicName)
      const definition = createMcpToolDefinition(inner, {
        name: publicName,
        rawName: tool.name,
        description: tool.description ?? '',
        inputSchema: tool.inputSchema,
        outputSchema: tool.outputSchema,
        async call(args, execution) {
          const combined = AbortSignal.any([execution.signal, lifetime.signal])
          combined.throwIfAborted()
          return access.execute(tool.name, args, execution, combined,
            (driverArgs, signal) => callDriverTool(tool.name, driverArgs, signal))
        },
      })
      inner.tools.register(definition)
    }
    inner.on('tools/execute', async (exec, next) => {
      if (!names.has(exec.name)) return next()
      const upstream = exec.signal
      exec.signal = AbortSignal.any([upstream, lifetime.signal])
      const operation = Promise.resolve().then(next)
      pending.add(operation)
      try {
        return await operation
      } finally {
        pending.delete(operation)
        exec.signal = upstream
      }
    })
    inner.systemPrompt.section({
      name: 'computer-use:cua-driver-native',
      order: inner.systemPrompt.getSectionOrder('TOOL_COMPUTER_USE'),
      text: GUIDANCE,
      retirement: 'The instructions for computer-use:cua-driver-native no longer apply.',
    })
  }
}
