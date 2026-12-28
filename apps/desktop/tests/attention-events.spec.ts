/**
 * Desktop turns Host `attention` messages into system notifications. The channel claims the whole `attention`
 * namespace, keeps one in-flight notice per kind, suppresses notices while the app window is focused, and
 * contains native notification failures so Host dispatch continues. Tests inject switches, copy, focus,
 * platform and the native transports, so no Electron userData or settings file is needed.
 */
import type { DesktopHostChannel, DesktopHostChild } from '../src/host-process.ts'
import type { AttentionChannelOptions, AttentionMessages, DesktopAttentionSettings } from '../src/attention-events.ts'
import { createAttentionChannel } from '../src/attention-events.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'

type AttentionKind = 'approval' | 'ask-user' | 'reminder' | 'message'
  | 'job-done' | 'goal-done' | 'team-done' | 'session-done'

const native = await vi.hoisted(async () => {
  const { EventEmitter } = await import('node:events')
  interface NoticeOptions { readonly title: string; readonly body: string; readonly silent: boolean }
  const notices: Notice[] = []
  class Notice extends EventEmitter {
    static isSupported = vi.fn(() => true)
    static failConstruct = false
    static failShow = false
    show = vi.fn(() => { if (Notice.failShow) throw new Error('notification show unavailable') })
    constructor(readonly options: NoticeOptions) {
      super()
      if (Notice.failConstruct) throw new Error('notification constructor unavailable')
      notices.push(this)
    }
  }
  const children: Array<InstanceType<typeof EventEmitter>> = []
  const spawn = vi.fn((_command: string, _args: readonly string[]) => {
    const child = new EventEmitter()
    children.push(child)
    return child
  })
  return { notices, children, spawn, Notice }
})
vi.mock('electron', () => ({ Notification: native.Notice }))
vi.mock('node:child_process', () => ({ spawn: native.spawn }))

const KINDS: AttentionKind[] = ['approval', 'ask-user', 'reminder', 'message',
  'job-done', 'goal-done', 'team-done', 'session-done']
const SETTING_KEYS: Array<[AttentionKind, keyof DesktopAttentionSettings]> = [
  ['approval', 'approval'],
  ['ask-user', 'askUser'],
  ['reminder', 'reminder'],
  ['message', 'message'],
  ['job-done', 'jobDone'],
  ['goal-done', 'goalDone'],
  ['team-done', 'teamDone'],
  ['session-done', 'sessionDone'],
]
const MESSAGES: AttentionMessages = {
  aboutProduct: 'DSH',
  attentionApproval: '审批等待处理',
  attentionAskUser: '提问等待回答',
  attentionReminder: '会话提醒',
  attentionMessage: '收到新消息',
  attentionJobDone: '后台任务完成',
  attentionGoalDone: '目标完成',
  attentionTeamDone: '团队任务完成',
  attentionSessionDone: '会话完成',
}

function attentionMessage(kind: string): unknown {
  return { type: 'attention', kind }
}

function hostChild(): DesktopHostChild {
  return { pid: 7, connected: true, send: vi.fn(() => true), kill: vi.fn(() => true) }
}

function switches(overrides: Partial<DesktopAttentionSettings> = {}): DesktopAttentionSettings {
  return { approval: true, askUser: true, reminder: true, message: true,
    jobDone: true, goalDone: true, teamDone: true, sessionDone: true, ...overrides }
}

interface SetupOptions {
  attention?: DesktopAttentionSettings | undefined
  focused?: boolean
  platform?: NodeJS.Platform
  messages?: () => AttentionMessages
}

function setup(options: SetupOptions = {}) {
  const focus = vi.fn()
  const settings: AttentionChannelOptions = {
    getAttention: () => 'attention' in options ? options.attention : switches(),
    messages: options.messages ?? (() => MESSAGES),
    focus,
    isFocused: () => options.focused ?? false,
    platform: options.platform ?? 'darwin',
  }
  const channel: DesktopHostChannel = createAttentionChannel(settings)
  const receiver = channel.attach(hostChild(), { fail: vi.fn(), stopping: vi.fn(() => false) })
  return { receiver, focus }
}

afterEach(() => {
  native.notices.length = 0
  native.children.length = 0
  native.spawn.mockClear()
  native.Notice.isSupported.mockReset()
  native.Notice.isSupported.mockReturnValue(true)
  native.Notice.failConstruct = false
  native.Notice.failShow = false
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('channel recognition', () => {
  it.each([...KINDS])('claims and notifies for a %s attention message', (kind) => {
    const f = setup()
    expect(f.receiver(attentionMessage(kind))).toBe(true)
    expect(native.notices).toHaveLength(1)
  })

  it.each([
    ['ready', { type: 'ready', url: 'http://127.0.0.1:3080/' }],
    ['missing type', { kind: 'message' }],
    ['null', null],
    ['array', []],
    ['number', 42],
    ['string', 'attention'],
  ] as Array<[string, unknown]>)('leaves %s to the shell events', (_label, value) => {
    const f = setup()
    expect(f.receiver(value)).toBe(false)
    expect(native.notices).toHaveLength(0)
  })

  it.each([
    ['unknown kind', { type: 'attention', kind: 'unknown' }],
    ['missing kind', { type: 'attention' }],
    ['non-string kind', { type: 'attention', kind: 7 }],
  ] as Array<[string, unknown]>)('claims but ignores an attention message with %s', (_label, value) => {
    const f = setup()
    expect(f.receiver(value)).toBe(true)
    expect(native.notices).toHaveLength(0)
  })

  it('still claims a valid message that carries extra fields', () => {
    const f = setup()
    expect(f.receiver({ type: 'attention', kind: 'message', title: 'ignored', requestId: 1 })).toBe(true)
  })
})

describe('independent switches', () => {
  it.each(SETTING_KEYS)('claims but suppresses the %s notice when its switch is off', (kind, key) => {
    const f = setup({ attention: switches({ [key]: false }) })
    expect(f.receiver(attentionMessage(kind))).toBe(true)
    expect(native.notices).toHaveLength(0)
  })

  it('defaults every switch to enabled when switches are absent', () => {
    const f = setup({ attention: undefined })
    for (const kind of KINDS) expect(f.receiver(attentionMessage(kind))).toBe(true)
    expect(native.notices).toHaveLength(KINDS.length)
  })

  it('reads switches on every event so a toggle takes effect without rebuilding the channel', () => {
    let current = switches()
    const focus = vi.fn()
    const channel = createAttentionChannel({
      getAttention: () => current, messages: () => MESSAGES, focus, isFocused: () => false, platform: 'darwin',
    })
    const receiver = channel.attach(hostChild(), { fail: vi.fn(), stopping: vi.fn(() => false) })
    current = switches({ message: false })
    expect(receiver(attentionMessage('message'))).toBe(true)
    expect(native.notices).toHaveLength(0)
    current = switches({ message: true })
    expect(receiver(attentionMessage('message'))).toBe(true)
    expect(native.notices).toHaveLength(1)
  })
})

describe('window focus', () => {
  it('suppresses notices while the application window is focused and resumes once it loses focus', () => {
    let focused = true
    const channel = createAttentionChannel({
      getAttention: () => switches(), messages: () => MESSAGES, focus: vi.fn(),
      isFocused: () => focused, platform: 'darwin',
    })
    const receiver = channel.attach(hostChild(), { fail: vi.fn(), stopping: vi.fn(() => false) })
    expect(receiver(attentionMessage('approval'))).toBe(true)
    expect(native.notices).toHaveLength(0)
    focused = false
    expect(receiver(attentionMessage('approval'))).toBe(true)
    expect(native.notices).toHaveLength(1)
  })
})

describe('notification content and click', () => {
  it('shows a non-silent notice with localized text and focuses the app on click', () => {
    const f = setup()
    f.receiver(attentionMessage('approval'))
    const notice = native.notices[0]!
    expect(notice.options).toEqual({ title: MESSAGES.aboutProduct, body: MESSAGES.attentionApproval, silent: false })
    expect(notice.show).toHaveBeenCalledOnce()
    expect(f.focus).not.toHaveBeenCalled()
    notice.emit('click')
    expect(f.focus).toHaveBeenCalledOnce()
  })

  it('reads the current copy on every event', () => {
    vi.useFakeTimers()
    let body = MESSAGES.attentionMessage
    const channel = createAttentionChannel({
      getAttention: () => switches(), messages: () => ({ ...MESSAGES, attentionMessage: body }), focus: vi.fn(),
      isFocused: () => false, platform: 'darwin',
    })
    const receiver = channel.attach(hostChild(), { fail: vi.fn(), stopping: vi.fn(() => false) })
    receiver(attentionMessage('message'))
    expect(native.notices[0]!.options.body).toBe(body)
    vi.advanceTimersByTime(5_000)
    body = '文案已更新'
    receiver(attentionMessage('message'))
    expect(native.notices[1]!.options.body).toBe(body)
  })
})

describe('native notification failures never interrupt dispatch', () => {
  it('does not throw and keeps dispatching when Notification.isSupported throws', () => {
    native.Notice.isSupported.mockImplementation(() => { throw new Error('daemon unavailable') })
    const f = setup()
    expect(() => f.receiver(attentionMessage('message'))).not.toThrow()
    expect(f.receiver(attentionMessage('message'))).toBe(true)
    expect(native.notices).toHaveLength(0)
    expect(f.receiver({ type: 'ready' })).toBe(false)
  })

  it('does not throw when the Notification constructor throws', () => {
    native.Notice.failConstruct = true
    const f = setup()
    expect(() => f.receiver(attentionMessage('reminder'))).not.toThrow()
    expect(f.receiver(attentionMessage('reminder'))).toBe(true)
    expect(native.notices).toHaveLength(0)
  })

  it('does not throw when show throws', () => {
    native.Notice.failShow = true
    const f = setup()
    expect(() => f.receiver(attentionMessage('message'))).not.toThrow()
    expect(f.receiver(attentionMessage('message'))).toBe(true)
    expect(native.notices.length).toBeGreaterThanOrEqual(1)
    expect(f.receiver({ type: 'ready' })).toBe(false)
  })

  it('releases the cooldown when reading the copy throws so a later event retries', () => {
    let fail = true
    const f = setup({ messages: () => { if (fail) throw new Error('locale unavailable'); return MESSAGES } })
    expect(() => f.receiver(attentionMessage('message'))).not.toThrow()
    expect(native.notices).toHaveLength(0)
    fail = false
    f.receiver(attentionMessage('message'))
    expect(native.notices).toHaveLength(1)
  })
})

describe('Linux D-Bus transport', () => {
  it('sends through gdbus on Linux instead of Electron Notification', () => {
    const f = setup({ platform: 'linux' })
    f.receiver(attentionMessage('approval'))
    expect(native.spawn).toHaveBeenCalledOnce()
    const [command, args] = native.spawn.mock.calls[0]!
    expect(command).toBe('gdbus')
    expect(args).toContain('org.freedesktop.Notifications.Notify')
    expect(args).toContain(MESSAGES.aboutProduct)
    expect(args).toContain(MESSAGES.attentionApproval)
    expect(native.notices).toHaveLength(0)
  })

  it('falls back to Electron Notification when gdbus fails to start', () => {
    native.spawn.mockImplementationOnce(() => { throw new Error('spawn gdbus ENOENT') })
    const f = setup({ platform: 'linux' })
    f.receiver(attentionMessage('message'))
    expect(native.notices).toHaveLength(1)
  })

  it('falls back to Electron Notification when gdbus exits with a failure or errors', () => {
    vi.useFakeTimers()
    const f = setup({ platform: 'linux' })
    f.receiver(attentionMessage('message'))
    native.children[0]!.emit('error', new Error('gdbus absent'))
    expect(native.notices).toHaveLength(1)

    vi.advanceTimersByTime(5_000)
    f.receiver(attentionMessage('message'))
    native.children[1]!.emit('exit', 1, null)
    expect(native.notices).toHaveLength(2)
  })

  it('does not duplicate an Electron notice after gdbus succeeds', () => {
    const f = setup({ platform: 'linux' })
    f.receiver(attentionMessage('reminder'))
    native.children[0]!.emit('exit', 0, null)
    expect(native.notices).toHaveLength(0)
  })
})

describe('event merging and cleanup', () => {
  it('collapses repeated events of one kind into one notice', () => {
    const f = setup()
    f.receiver(attentionMessage('message'))
    f.receiver(attentionMessage('message'))
    f.receiver(attentionMessage('message'))
    expect(native.notices).toHaveLength(1)
  })

  it('keeps merging scoped to the kind', () => {
    const f = setup()
    f.receiver(attentionMessage('message'))
    f.receiver(attentionMessage('message'))
    f.receiver(attentionMessage('reminder'))
    expect(native.notices).toHaveLength(2)
  })

  it('releases a merged kind after its cooldown', () => {
    vi.useFakeTimers()
    const f = setup()
    f.receiver(attentionMessage('message'))
    f.receiver(attentionMessage('message'))
    expect(native.notices).toHaveLength(1)
    vi.advanceTimersByTime(4_999)
    f.receiver(attentionMessage('message'))
    expect(native.notices).toHaveLength(1)
    vi.advanceTimersByTime(1)
    f.receiver(attentionMessage('message'))
    expect(native.notices).toHaveLength(2)
  })

  it('uses a longer aggregation window for session completion', () => {
    vi.useFakeTimers()
    const f = setup()
    f.receiver(attentionMessage('session-done'))
    vi.advanceTimersByTime(29_999)
    f.receiver(attentionMessage('session-done'))
    expect(native.notices).toHaveLength(1)
    vi.advanceTimersByTime(1)
    f.receiver(attentionMessage('session-done'))
    expect(native.notices).toHaveLength(2)
  })

  it('does not notify at all when the platform lacks notification support', () => {
    native.Notice.isSupported.mockReturnValue(false)
    const f = setup()
    for (const kind of KINDS) expect(f.receiver(attentionMessage(kind))).toBe(true)
    expect(native.notices).toHaveLength(0)
  })
})
