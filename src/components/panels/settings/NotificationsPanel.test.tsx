import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { NotificationsPanel } from './NotificationsPanel'
import type { NotifyConfigView } from '../../../api/rpc/notifications'
import { useChatStore } from '../../../store/chat'
import { DEFAULT_SHARED_NOTIFY_PREFS, getNotifyPrefs, setNotifyPrefs } from '../../../store/notifyConfig'
import { useToastStore } from '../../../store/toast'

const mockTransport = vi.hoisted(() => ({
  onEvent: () => () => {},
  getNotifications: vi.fn<() => Promise<NotifyConfigView>>(),
  putNotifications: vi.fn(),
  testNotifications: vi.fn(),
}))

vi.mock('../../../api/client', () => ({ transport: mockTransport }))

const baseView: NotifyConfigView = {
  enabled: true,
  browserEnabled: false,
  serverUrl: '',
  topic: 'capri-demo',
  hasToken: true,
  skipWhenViewing: true,
  events: {
    approvalRequired: true,
    turnComplete: true,
    error: true,
    taskComplete: false,
  },
  defaultServerUrl: 'https://ntfy.example.com',
  defaultServerConfigured: true,
}

const origNotification = (globalThis as Record<string, unknown>).Notification

function stubNotification(permission: NotificationPermission, nextOnRequest: NotificationPermission = permission) {
  const ctor = vi.fn(function (this: unknown) {
    return { close: vi.fn() }
  }) as ReturnType<typeof vi.fn> & {
    permission: NotificationPermission
    requestPermission: ReturnType<typeof vi.fn>
  }
  ctor.permission = permission
  ctor.requestPermission = vi.fn(async () => {
    ctor.permission = nextOnRequest
    return nextOnRequest
  })
  ;(globalThis as Record<string, unknown>).Notification = ctor
  return ctor
}

describe('NotificationsPanel', () => {
  beforeEach(() => {
    useChatStore.setState({ mode: 'hub' })
    setNotifyPrefs(DEFAULT_SHARED_NOTIFY_PREFS)
    stubNotification('granted')
    mockTransport.getNotifications.mockReset().mockResolvedValue(baseView)
    mockTransport.putNotifications.mockReset().mockImplementation(async (payload) => ({
      ...baseView,
      ...payload,
      browserEnabled: payload.browserEnabled ?? baseView.browserEnabled,
      hasToken: payload.token === '' ? false : payload.token ? true : baseView.hasToken,
    }))
    mockTransport.testNotifications.mockReset().mockResolvedValue(undefined)
    useToastStore.setState({ toasts: [] })
  })

  afterEach(() => {
    if (origNotification === undefined) delete (globalThis as Record<string, unknown>).Notification
    else (globalThis as Record<string, unknown>).Notification = origNotification
  })

  it('loads saved config, toggles browser+shared events, omits untouched token, and syncs live prefs', async () => {
    render(<NotificationsPanel />)
    const topicInput = await screen.findByLabelText('Topic')
    expect((topicInput as HTMLInputElement).value).toBe('capri-demo')
    expect((screen.getByLabelText('服务器') as HTMLInputElement).placeholder).toBe('https://ntfy.example.com')

    await act(async () => {
      fireEvent.click(screen.getByRole('switch', { name: '浏览器通知' }))
    })
    fireEvent.click(screen.getByRole('switch', { name: '后台任务' }))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '保存' }))
    })

    await waitFor(() => expect(mockTransport.putNotifications).toHaveBeenCalledTimes(1))
    const payload = mockTransport.putNotifications.mock.calls[0][0]
    expect(payload).toEqual({
      enabled: true,
      browserEnabled: true,
      serverUrl: '',
      topic: 'capri-demo',
      skipWhenViewing: true,
      events: {
        approvalRequired: true,
        turnComplete: true,
        error: true,
        taskComplete: true,
      },
    })
    expect('token' in payload).toBe(false)
    expect(getNotifyPrefs().browserEnabled).toBe(true)
    expect(getNotifyPrefs().events.taskComplete).toBe(true)
  })

  it('requests permission when enabling browser notifications and blocks when denied', async () => {
    const ctor = stubNotification('default', 'denied')
    render(<NotificationsPanel />)
    await screen.findByLabelText('Topic')

    await act(async () => {
      fireEvent.click(screen.getByRole('switch', { name: '浏览器通知' }))
    })
    expect(ctor.requestPermission).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('switch', { name: '浏览器通知' })).toHaveAttribute('aria-checked', 'false')
    expect(await screen.findByRole('alert')).toHaveTextContent('未授予通知权限')
  })

  it('sends empty string token when cleared and surfaces test failure', async () => {
    mockTransport.testNotifications.mockRejectedValueOnce(new Error('ntfy 返回 HTTP 403'))
    render(<NotificationsPanel />)
    await screen.findByLabelText('Topic')

    fireEvent.click(screen.getByRole('button', { name: '清除' }))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '保存' }))
    })
    await waitFor(() => expect(mockTransport.putNotifications).toHaveBeenCalledTimes(1))
    expect(mockTransport.putNotifications.mock.calls[0][0].token).toBe('')

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '发送测试' }))
    })
    expect(await screen.findByRole('alert')).toHaveTextContent('ntfy 返回 HTTP 403')
  })

  it('generates a valid random topic and passes unsaved edits to testNotifications', async () => {
    mockTransport.getNotifications.mockResolvedValueOnce({
      ...baseView,
      enabled: false,
      topic: '',
      hasToken: false,
    })
    render(<NotificationsPanel />)
    await screen.findByLabelText('Topic')

    expect(screen.getByRole('button', { name: '发送测试' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '随机' }))
    const generated = (screen.getByLabelText('Topic') as HTMLInputElement).value
    expect(generated).toMatch(/^capri-[0-9a-f]{16}$/)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '发送测试' }))
    })
    expect(mockTransport.testNotifications).toHaveBeenCalledWith(
      expect.objectContaining({ topic: generated }),
    )
  })

  it('in local mode hides ntfy section and persists browser+shared switches immediately', async () => {
    useChatStore.setState({ mode: 'local' })
    const ctor = stubNotification('granted')
    render(<NotificationsPanel />)

    expect(screen.queryByLabelText('Topic')).not.toBeInTheDocument()
    expect(mockTransport.getNotifications).not.toHaveBeenCalled()

    await act(async () => {
      fireEvent.click(screen.getByRole('switch', { name: '浏览器通知' }))
    })
    fireEvent.click(screen.getByRole('switch', { name: '执行错误' }))
    expect(getNotifyPrefs().browserEnabled).toBe(true)
    expect(getNotifyPrefs().events.error).toBe(false)

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '测试' }))
    })
    expect(ctor).toHaveBeenCalledWith('Capri 测试通知', expect.objectContaining({ body: expect.any(String) }))
  })
})
