import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { linuxCuaEnabledAtStartup } from '../src/linux-cua-startup.ts'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

async function profile(bundles: string[], patch?: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'dsh-linux-cua-startup-'))
  roots.push(root)
  await writeFile(join(root, 'package.json'), JSON.stringify({
    name: 'dsh-profile-test',
    private: true,
    dsh: { profile: { bundles } },
  }))
  if (patch !== undefined) await writeFile(join(root, 'cordis.patch.yml'), patch)
  return root
}

describe('Linux CUA startup profile check', () => {
  it('is off when the Linux bundle is not selected', async () => {
    const dir = await profile(['@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app'])
    expect(linuxCuaEnabledAtStartup(dir)).toBe(false)
  })

  it('is on after the Linux bundle is selected without a disabling patch', async () => {
    const dir = await profile(['@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-cua-linux-bundle'])
    expect(linuxCuaEnabledAtStartup(dir)).toBe(true)
  })

  it('honors the built-in Computer use switch and a disabled row', async () => {
    const disabledSwitch = await profile([
      '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-cua-linux-bundle',
    ], '- id: ui-cua\n  config:\n    enabled: false\n')
    expect(linuxCuaEnabledAtStartup(disabledSwitch)).toBe(false)

    const disabledRow = await profile([
      '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-cua-linux-bundle',
    ], '- id: ui-cua\n  disabled: true\n')
    expect(linuxCuaEnabledAtStartup(disabledRow)).toBe(false)

    const reenabled = await profile([
      '@deepseek-ai/dsh-web-app', '@deepseek-ai/dsh-cua-linux-bundle',
    ], '- id: ui-cua\n  config:\n    enabled: false\n- id: ui-cua\n  config:\n    enabled: true\n')
    expect(linuxCuaEnabledAtStartup(reenabled)).toBe(true)
  })

  it('is off when the profile manifest or patch cannot be read', async () => {
    const dir = await profile(['@deepseek-ai/dsh-cua-linux-bundle'], '- id: [\n')
    expect(linuxCuaEnabledAtStartup(dir)).toBe(false)
    expect(linuxCuaEnabledAtStartup(join(dir, 'missing'))).toBe(false)
  })
})
