/** Linux Computer use stays disabled in the Web layer until its optional bundle is selected. */
import { fileURLToPath } from 'node:url'
import { composeEntries, loadOverlayPatches } from '@deepseek-ai/dsh-app-boot'
import { interpolate, type EntryOptions } from '@deepseek-ai/cordis-plugin-loader'
import { expect, it } from 'vitest'

function runtimeRows(rows: ReturnType<typeof composeEntries>): EntryOptions[] {
  return rows.find(row => row.id === 'cua-runtime')!.config as EntryOptions[]
}

it('enables the Linux provider only after the optional bundle is applied', () => {
  const web = loadOverlayPatches('web', fileURLToPath(new URL('../../../bundle/web-app/cua.patch.yml', import.meta.url)))
  const linux = loadOverlayPatches('linux', fileURLToPath(new URL('../cordis.patch.yml', import.meta.url)))

  const before = composeEntries([web])
  const uiBefore = before.find(row => row.id === 'ui-cua')!
  expect(interpolate({ process: { platform: 'linux' } }, uiBefore.disabled)).toBe(true)
  expect(runtimeRows(before).find(row => row.id === 'cua-driver-native')).toBeUndefined()

  const rows = composeEntries([web, linux])
  expect(rows.find(row => row.id === 'ui-cua')!.disabled).toBe(false)
  expect(runtimeRows(rows)).toContainEqual({
    id: 'cua-driver-native',
    name: '@deepseek-ai/dsh-experimental-computer-use-cua-driver-native',
    inject: ['cuaEnabled'],
  })
  for (const id of ['app-cast', 'cua-animations']) {
    const row = runtimeRows(rows).find(entry => entry.id === id)!
    expect(interpolate({ process: { platform: 'linux' } }, row.disabled)).toBe(true)
  }
})
