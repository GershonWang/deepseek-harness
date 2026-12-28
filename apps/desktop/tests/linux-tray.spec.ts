import { beforeEach, expect, it, vi } from 'vitest'
import { hasLinuxTrayHost, hasLinuxTrayItem } from '../src/linux-tray.ts'

const execute = vi.hoisted(() => vi.fn<(file: string, args: readonly string[], options?: unknown) => Promise<{ stdout: string }>>())
vi.mock('node:child_process', async (importOriginal) => {
  const original = await importOriginal<typeof import('node:child_process')>()
  const { promisify } = await import('node:util')
  return { ...original, execFile: Object.assign(vi.fn(), { [promisify.custom]: execute }) }
})

beforeEach(() => { execute.mockReset() })

function itemsOutput(items: readonly string[]): { stdout: string } {
  return { stdout: JSON.stringify({ data: items }) }
}

it.each(['@', '/'])('recognizes its own pid-based tray indicator separated by %s without querying the bus pid', async (separator) => {
  execute.mockResolvedValueOnce({ stdout: '{"data":true}' })
    .mockResolvedValueOnce(itemsOutput([`org.freedesktop.StatusNotifierItem-${process.pid}-1${separator}StatusNotifierItem`]))
  expect(await hasLinuxTrayItem()).toBe(true)
  expect(execute).toHaveBeenCalledTimes(2)
  expect(execute.mock.calls.some(call => Array.isArray(call[1]) && call[1].includes('GetConnectionUnixProcessID'))).toBe(false)
})

it('recognizes its own indicator even when the session bus runs in a different PID namespace', async () => {
  // Linglong: the host bus reports the host PID while the service name carries the sandbox PID.
  execute.mockResolvedValueOnce({ stdout: '{"data":true}' })
    .mockResolvedValueOnce(itemsOutput([`org.kde.StatusNotifierItem-${process.pid}-2/StatusNotifierItem`]))
  expect(await hasLinuxTrayItem()).toBe(true)
  expect(execute).toHaveBeenCalledTimes(2)
})

it('falls back to the bus owner pid for indicators addressed by a unique bus name', async () => {
  execute.mockResolvedValueOnce({ stdout: '{"data":true}' })
    .mockResolvedValueOnce(itemsOutput([':1.42/StatusNotifierItem']))
    .mockResolvedValueOnce({ stdout: JSON.stringify({ data: [process.pid] }) })
  expect(await hasLinuxTrayItem()).toBe(true)
  expect(execute).toHaveBeenLastCalledWith('busctl', expect.arrayContaining(['GetConnectionUnixProcessID', ':1.42']), expect.any(Object))
})

it('rejects a missing host and indicators belonging to other processes', async () => {
  execute.mockResolvedValueOnce({ stdout: '{"data":false}' })
  expect(await hasLinuxTrayHost()).toBe(false)
  execute.mockResolvedValueOnce({ stdout: '{"data":true}' })
    .mockResolvedValueOnce(itemsOutput([
      `org.freedesktop.StatusNotifierItem-${process.pid + 1}-1/StatusNotifierItem`,
      ':1.43/StatusNotifierItem',
    ]))
    .mockResolvedValueOnce({ stdout: JSON.stringify({ data: [process.pid + 1] }) })
  expect(await hasLinuxTrayItem()).toBe(false)
})
