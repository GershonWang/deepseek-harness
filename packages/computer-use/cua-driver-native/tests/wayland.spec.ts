import { expect, it } from 'vitest'
import { enableWaylandBackend, WAYLAND_BACKEND_ENV } from '../src/wayland.ts'

it('enables the Cua Driver native Wayland backend on the selected environment', () => {
  const env: NodeJS.ProcessEnv = {}
  enableWaylandBackend(env)
  expect(env[WAYLAND_BACKEND_ENV]).toBe('1')
})

it('overrides a previously disabled flag when the opt-in is enabled', () => {
  const env: NodeJS.ProcessEnv = { [WAYLAND_BACKEND_ENV]: '0' }
  enableWaylandBackend(env)
  expect(env[WAYLAND_BACKEND_ENV]).toBe('1')
})
