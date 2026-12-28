import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  LINUX_ATSPI_CONFIG_NAME,
  activateLinuxAccessibility,
  hasAccessibilityBusAddress,
  hasLinuxAtSpiAssets,
  linuxAtSpiAssetsDir,
  processIdsForExecutable,
  renderAccessibilityConfig,
  renderRegistryService,
} from '../src/linux-at-spi.ts'

describe('linux AT-SPI assets', () => {
  it('resolves the bundled assets under the application prefix', () => {
    expect(linuxAtSpiAssetsDir('/opt/apps/example/files')).toBe('/opt/apps/example/files/share/dsh-atspi')
  })

  it('requires every bundled AT-SPI asset before activation', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-atspi-assets-'))
    try {
      expect(hasLinuxAtSpiAssets(root)).toBe(false)
      await expect(activateLinuxAccessibility(root)).resolves.toBeUndefined()
      const assets = join(root, 'share', 'dsh-atspi')
      await mkdir(assets, { recursive: true })
      for (const file of ['at-spi-bus-launcher', 'at-spi2-registryd', 'accessibility.conf']) {
        await writeFile(join(assets, file), '')
      }
      expect(hasLinuxAtSpiAssets(root)).toBe(true)
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('rewrites the accessibility service directory and rejects templates without it', () => {
    const template = '<busconfig>\n<servicedir>/usr/share/dbus-1/accessibility-services</servicedir>\n</busconfig>\n'
    expect(renderAccessibilityConfig(template, '/run/user/1000/dsh-atspi/services')).toBe(
      '<busconfig>\n<servicedir>/run/user/1000/dsh-atspi/services</servicedir>\n</busconfig>\n',
    )
    expect(renderAccessibilityConfig('<busconfig/>', '/run/user/1000/services')).toBeUndefined()
  })

  it('points the registry activation at the bundled executable', () => {
    expect(renderRegistryService('/opt/apps/example/files/share/dsh-atspi/at-spi2-registryd')).toBe(
      '[D-BUS Service]\nName=org.a11y.atspi.Registry\nExec=/opt/apps/example/files/share/dsh-atspi/at-spi2-registryd\n',
    )
  })

  it('recognizes only a Unix bus address in a dbus-send reply', () => {
    expect(hasAccessibilityBusAddress('   string "unix:path=/run/user/1000/at-spi/bus"')).toBe(true)
    expect(hasAccessibilityBusAddress('Error: service unknown')).toBe(false)
    expect(hasAccessibilityBusAddress('   string ""')).toBe(false)
  })

  it('keeps the runtime config name aligned with the build-time launcher patch', () => {
    expect(LINUX_ATSPI_CONFIG_NAME).toBe('atspi-accessibility.conf')
  })

  it('finds only processes whose argv[0] matches the bundled registryd', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-atspi-proc-'))
    try {
      const registryd = '/opt/apps/example/files/share/dsh-atspi/at-spi2-registryd'
      const cmdlines: Record<string, string> = {
        '100': `${registryd}\0--launch-immediately\0`,
        '101': '/usr/libexec/at-spi2-registryd\0',
        '102': `${registryd}-helper\0`,
        '103': '',
        'not-a-pid': `${registryd}\0`,
      }
      for (const [entry, cmdline] of Object.entries(cmdlines)) {
        await mkdir(join(root, entry))
        await writeFile(join(root, entry, 'cmdline'), cmdline)
      }
      expect(await processIdsForExecutable(registryd, root)).toEqual([100])
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('returns no processes when the proc root is unavailable', async () => {
    expect(await processIdsForExecutable('/opt/apps/example/files/share/dsh-atspi/at-spi2-registryd',
      '/path/that/does/not/exist')).toEqual([])
  })
})
