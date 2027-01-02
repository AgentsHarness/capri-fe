import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyHubNotifyConfig,
  browserNotificationPermission,
  DEFAULT_SHARED_NOTIFY_PREFS,
  getNotifyPrefs,
  requestBrowserNotificationPermission,
  setNotifyPrefs,
  shouldBrowserNotify,
  shouldNotify,
  systemNotify,
  tabUnfocused,
} from './notifyConfig'

beforeEach(() => {
  setNotifyPrefs(DEFAULT_SHARED_NOTIFY_PREFS)
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('tabUnfocused', () => {
  it('hidden 或失焦 → true（jsdom 默认 hidden=true，需显式 stub）', () => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    expect(tabUnfocused()).toBe(false)

    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    expect(tabUnfocused()).toBe(true)

    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    vi.spyOn(document, 'hasFocus').mockReturnValue(false)
    expect(tabUnfocused()).toBe(true)
  })
})

describe('shouldBrowserNotify', () => {
  it('browserEnabled=false → 恒 false', () => {
    setNotifyPrefs({ browserEnabled: false })
    expect(shouldBrowserNotify('turnComplete', { viewingThisSession: false })).toBe(false)
    expect(shouldNotify('turn_complete', false)).toBe(false)
  })

  it('事件开关关闭 → 对应类别 false，其余照常 true', () => {
    setNotifyPrefs({
      browserEnabled: true,
      skipWhenViewing: false,
      events: { approvalRequired: true, turnComplete: false, error: true, taskComplete: false },
    })
    expect(shouldBrowserNotify('turnComplete')).toBe(false)
    expect(shouldBrowserNotify('taskComplete')).toBe(false)
    expect(shouldBrowserNotify('approvalRequired')).toBe(true)
    expect(shouldBrowserNotify('error')).toBe(true)
    expect(shouldNotify('turn_stalled')).toBe(true)
    expect(shouldNotify('session_ready')).toBe(false)
  })

  it('skipWhenViewing=true 时：聚焦看当前会话抑制，切走或看其他会话照常通知', () => {
    setNotifyPrefs({ browserEnabled: true, skipWhenViewing: true })
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)

    // 正在聚焦看当前会话 → 免打扰
    expect(shouldBrowserNotify('turnComplete', { viewingThisSession: true })).toBe(false)
    // 聚焦在别的会话 → 照常提醒（点击可跳转）
    expect(shouldBrowserNotify('turnComplete', { viewingThisSession: false })).toBe(true)

    // 标签页失焦/切走 → 即便是当前会话也应提醒
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    expect(shouldBrowserNotify('turnComplete', { viewingThisSession: true })).toBe(true)
  })

  it('skipWhenViewing=false 时：聚焦看当前会话也通知', () => {
    setNotifyPrefs({ browserEnabled: true, skipWhenViewing: false })
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false)
    vi.spyOn(document, 'hasFocus').mockReturnValue(true)
    expect(shouldBrowserNotify('turnComplete', { viewingThisSession: true })).toBe(true)
  })

  it('applyHubNotifyConfig 同步共享配置到本地状态', () => {
    applyHubNotifyConfig({
      browserEnabled: true,
      skipWhenViewing: false,
      events: { approvalRequired: false, turnComplete: true, error: true, taskComplete: false },
    })
    expect(getNotifyPrefs()).toEqual({
      browserEnabled: true,
      skipWhenViewing: false,
      events: { approvalRequired: false, turnComplete: true, error: true, taskComplete: false },
    })
  })
})

describe('browser permission & systemNotify', () => {
  it('Notification 不可用 → unsupported / false', async () => {
    const original = (globalThis as Record<string, unknown>).Notification
    delete (globalThis as Record<string, unknown>).Notification
    try {
      expect(browserNotificationPermission()).toBe('unsupported')
      expect(await requestBrowserNotificationPermission()).toBe('unsupported')
      expect(systemNotify('t', 'b')).toBe(false)
    } finally {
      if (original !== undefined) (globalThis as Record<string, unknown>).Notification = original
    }
  })

  it('无权限 → false；granted → 触发并挂载 onclick；default → 请求权限', async () => {
    const instance = { close: vi.fn(), onclick: undefined as (() => void) | undefined }
    const ctor = vi.fn(function (this: unknown) {
      return instance
    }) as ReturnType<typeof vi.fn> & {
      permission: NotificationPermission
      requestPermission: ReturnType<typeof vi.fn>
    }
    ctor.requestPermission = vi.fn(async () => {
      ctor.permission = 'granted'
      return 'granted'
    })
    const original = (globalThis as Record<string, unknown>).Notification
    ;(globalThis as Record<string, unknown>).Notification = ctor
    try {
      ctor.permission = 'default'
      expect(await requestBrowserNotificationPermission()).toBe('granted')
      expect(ctor.requestPermission).toHaveBeenCalledTimes(1)

      ctor.permission = 'denied'
      expect(systemNotify('t', 'b')).toBe(false)

      ctor.permission = 'granted'
      const open = vi.fn()
      const focusSpy = vi.spyOn(window, 'focus').mockImplementation(() => {})
      expect(systemNotify('标题', '正文', { tag: 'k1', open })).toBe(true)
      expect(ctor).toHaveBeenCalledWith('标题', { body: '正文', tag: 'k1' })
      instance.onclick?.()
      expect(focusSpy).toHaveBeenCalledTimes(1)
      expect(instance.close).toHaveBeenCalledTimes(1)
      expect(open).toHaveBeenCalledTimes(1)

      ctor.mockImplementationOnce(function () {
        throw new Error('blocked')
      })
      expect(systemNotify('t', 'b')).toBe(false)
    } finally {
      if (original === undefined) delete (globalThis as Record<string, unknown>).Notification
      else (globalThis as Record<string, unknown>).Notification = original
    }
  })
})
