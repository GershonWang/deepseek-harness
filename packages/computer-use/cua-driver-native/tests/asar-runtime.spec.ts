import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, it } from 'vitest'
import { unpackedCuaDriverPackageJson } from '../src/asar-runtime.ts'

it('maps a platform package manifest inside app.asar to its unpacked directory', async () => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-cua-asar-'))
  try {
    const packageJson = join('dsh', 'node_modules', '@trycua', 'cua-driver-linux-x64-gnu', 'package.json')
    const resolved = join(root, 'app.asar', packageJson)
    const unpacked = join(root, 'app.asar.unpacked', packageJson)
    await mkdir(dirname(unpacked), { recursive: true })
    expect(unpackedCuaDriverPackageJson(resolved)).toBe(unpacked)
    expect(unpackedCuaDriverPackageJson(unpacked)).toBeUndefined()
    expect(unpackedCuaDriverPackageJson(join(root, 'other', packageJson))).toBeUndefined()
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
