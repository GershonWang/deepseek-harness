import { describe, expect, it } from 'vitest'
import {
  LINUX_ATSPI_CONFIG_NAME,
  hasAccessibilityBusAddress,
  linuxAtSpiAssetsDir,
  renderAccessibilityConfig,
  renderRegistryService,
} from '../src/linux-at-spi.ts'

describe('linux AT-SPI assets', () => {
  it('resolves the bundled assets under the application prefix', () => {
    expect(linuxAtSpiAssetsDir('/opt/apps/example/files')).toBe('/opt/apps/example/files/share/dsh-atspi')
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
})
