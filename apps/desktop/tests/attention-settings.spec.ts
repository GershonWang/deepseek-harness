import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { DesktopSettingsFile, resolveDesktopAttention } from '../src/settings-file.ts'
import { readDesktopSettings } from '../src/settings.ts'

const ALL_ON = {
  approval: true, askUser: true, reminder: true, message: true,
  jobDone: true, goalDone: true, teamDone: true, sessionDone: true,
}

function fixture() {
  const userData = mkdtempSync(join(tmpdir(), 'dsh-desktop-attention-'))
  onTestFinished(() => { rmSync(userData, { recursive: true, force: true }) })
  mkdirSync(join(userData, 'desktop'))
  return { userData, path: join(userData, 'desktop', 'settings.json') }
}

it('defaults every reminder switch to enabled and honors only explicit booleans', () => {
  expect(resolveDesktopAttention(undefined)).toEqual(ALL_ON)
  expect(resolveDesktopAttention('anything')).toEqual(ALL_ON)
  expect(resolveDesktopAttention({ approval: 'no', message: 0, jobDone: null })).toEqual(ALL_ON)
  expect(resolveDesktopAttention({
    approval: false, askUser: false, reminder: false, message: false,
    jobDone: false, goalDone: false, teamDone: false, sessionDone: false, report: false, unknown: false,
  })).toEqual({
    approval: false, askUser: false, reminder: false, message: false,
    jobDone: false, goalDone: false, teamDone: false, sessionDone: false,
  })
})

it('loads the saved switches independently of update preferences and corrupt window geometry', async () => {
  const { userData, path } = fixture()
  writeFileSync(path, JSON.stringify({
    version: '1',
    updates: { allowTestAuthPopupWindow: true, channel: 'stable' },
    window: { width: 'wide' },
    attention: { message: false, sessionDone: false },
  }))
  const settings = await readDesktopSettings(userData)
  expect(settings.attention).toEqual({ ...ALL_ON, message: false, sessionDone: false })
  expect(settings.updates.allowTestAuthPopupWindow).toBe(true)
  expect(settings.window).toBeUndefined()
})

it('persists changed switches while preserving unknown fields and other preferences', async () => {
  const { userData, path } = fixture()
  const raw = {
    version: '1',
    custom: { keep: true },
    updates: { channel: 'develop', allowTestAuthPopupWindow: true },
    attention: { approval: false, futureCategory: false },
  }
  writeFileSync(path, JSON.stringify(raw))
  const file = new DesktopSettingsFile(userData)
  const next = resolveDesktopAttention({ ...raw.attention, message: false })
  await file.saveAttention(next)

  const saved = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>
  expect(saved.custom).toEqual({ keep: true })
  expect(saved.updates).toEqual({ channel: 'develop', allowTestAuthPopupWindow: true })
  expect(saved.attention).toEqual({ approval: false, futureCategory: false, message: false, askUser: true,
    reminder: true, jobDone: true, goalDone: true, teamDone: true, sessionDone: true })
})

it('does not write the settings file when reading it fails', async () => {
  const { userData, path } = fixture()
  mkdirSync(path)
  const file = new DesktopSettingsFile(userData)
  await expect(file.saveAttention(ALL_ON)).rejects.toBeDefined()
})
