import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { SessionInbox } from './SessionInbox'
import { useChatStore } from '../../store/chat'
import { transport } from '../../api/client'
import { connectedRuntime } from '../../test/runtime'

vi.mock('../../api/client', () => ({
  transport: {
    onEvent: vi.fn(() => () => {}),
    onStatus: vi.fn(() => () => {}),
    prefsOrigin: vi.fn(() => undefined),
    providers: {
      catalog: {
        inboxList: vi.fn(),
        inboxSetDelivery: vi.fn(),
        inboxCancel: vi.fn(),
      },
    },
  },
}))

describe('SessionInbox', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useChatStore.setState({
      sessionId: 's1',
      cwd: '/repo',
      conn: 'ready',
      historyLoading: false,
      newSessionPending: false,
      guestIdentity: undefined,
      ...connectedRuntime('opencode', { 'catalog.inbox': true, 'catalog.inbox.manage': true }),
      sessionInbox: [],
    })
  })

  it('loads inbox items, toggles delivery, and cancels an item', async () => {
    vi.mocked(transport.providers.catalog.inboxList).mockResolvedValue([
      { id: 'in_1', type: 'user', delivery: 'queue', text: 'queued from tui' },
      { id: 'in_2', type: 'compaction', delivery: 'steer', text: '' },
    ])
    vi.mocked(transport.providers.catalog.inboxSetDelivery).mockResolvedValue({ ok: true })
    vi.mocked(transport.providers.catalog.inboxCancel).mockResolvedValue({ ok: true })

    render(<SessionInbox />)

    await waitFor(() => {
      expect(screen.getByText('queued from tui')).toBeTruthy()
      expect(screen.getByText('[压缩]')).toBeTruthy()
    })

    fireEvent.click(screen.getByRole('button', { name: '队列' }))
    await waitFor(() => {
      expect(transport.providers.catalog.inboxSetDelivery).toHaveBeenCalledWith(
        { sessionId: 's1', cwd: '/repo', runtimeId: 'opencode' },
        'in_1',
        'steer',
      )
    })

    fireEvent.click(screen.getByRole('button', { name: '取消待投递消息 queued from tui' }))
    await waitFor(() => {
      expect(transport.providers.catalog.inboxCancel).toHaveBeenCalledWith(
        { sessionId: 's1', cwd: '/repo', runtimeId: 'opencode' },
        'in_1',
      )
      expect(screen.queryByText('queued from tui')).toBeNull()
    })
  })

  it('hides controls in readonly mode', async () => {
    vi.mocked(transport.providers.catalog.inboxList).mockResolvedValue([
      { id: 'in_1', type: 'user', delivery: 'steer', text: 'read only item' },
    ])

    render(<SessionInbox readonly />)

    await waitFor(() => {
      expect(screen.getByText('read only item')).toBeTruthy()
    })
    expect(screen.queryByRole('button', { name: '引导' })).toBeNull()
    expect(screen.queryByRole('button', { name: /取消待投递消息/ })).toBeNull()
  })
})
