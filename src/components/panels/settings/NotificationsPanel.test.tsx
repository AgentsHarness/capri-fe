import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { NotificationsPanel } from './NotificationsPanel'
import type { NotifyConfigView } from '../../../api/rpc/notifications'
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

describe('NotificationsPanel', () => {
  beforeEach(() => {
    mockTransport.getNotifications.mockReset().mockResolvedValue(baseView)
    mockTransport.putNotifications.mockReset().mockImplementation(async (payload) => ({
      ...baseView,
      ...payload,
      hasToken: payload.token === '' ? false : payload.token ? true : baseView.hasToken,
    }))
    mockTransport.testNotifications.mockReset().mockResolvedValue(undefined)
    useToastStore.setState({ toasts: [] })
  })

  it('loads saved config and omits token on save when untouched', async () => {
    render(<NotificationsPanel />)
    const topicInput = await screen.findByLabelText('Topic')
    expect((topicInput as HTMLInputElement).value).toBe('capri-demo')
    expect((screen.getByLabelText('服务器') as HTMLInputElement).placeholder).toBe('https://ntfy.example.com')

    fireEvent.click(screen.getByRole('switch', { name: '后台任务' }))
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: '保存' }))
    })

    await waitFor(() => expect(mockTransport.putNotifications).toHaveBeenCalledTimes(1))
    const payload = mockTransport.putNotifications.mock.calls[0][0]
    expect(payload).toEqual({
      enabled: true,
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
})
