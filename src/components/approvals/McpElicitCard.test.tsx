import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { useChatStore } from '../../store/chat'
import { useToastStore } from '../../store/toast'
import { McpElicitCard } from './McpElicitCard'
import { clearUrlWait, dismissUrlWait, urlWaitSnapshot } from '../../store/mcpElicitWait'

const respondXai = vi.fn(async () => {
  useChatStore.setState({ xaiRequests: [] })
  return true
})

afterEach(() => {
  clearUrlWait()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

beforeEach(() => {
  respondXai.mockClear()
  useToastStore.setState({ toasts: [] })
  useChatStore.setState({
    hostId: 'host', sessionId: 's1',
    xaiRequests: [
      {
        requestId: 'el-1',
        sessionId: 's1', receivedAt: 1, interactionKind: 'mcp_elicit', method: 'x.ai/mcp/elicit',
        params: {
          mode: 'form',
          serverName: 'github',
          message: 'Need an email',
          sessionId: 's1',
          toolCallId: 't1',
          requestedSchema: {
            type: 'object',
            required: ['email'],
            properties: { email: { type: 'string', title: '邮箱' } },
          },
        },
      },
    ],
    respondXai,
  } as never)
})

describe('McpElicitCard', () => {
  it.each(['timeout', 'complete', 'failed'])('cleans up URL waits without sending a second response: %s', async outcome => {
    vi.useFakeTimers()
    vi.spyOn(window, 'open').mockReturnValue(null)
    const req = useChatStore.getState().xaiRequests[0]
    const params = { mode: 'url', url: 'https://example.test', elicitationId: 'id' }
    useChatStore.setState({ xaiRequests: [{ ...req, params }] })
    if (outcome === 'failed') respondXai.mockResolvedValueOnce(false)
    render(<McpElicitCard />)
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '接受' })) })
    if (outcome === 'failed') {
      expect(urlWaitSnapshot()).toBeNull()
      expect(screen.getByRole('button', { name: '接受' })).toBeEnabled()
      return
    }
    act(() => { vi.advanceTimersByTime(899_999) })
    expect(screen.queryByTestId('mcp-elicit')).not.toBeNull()
    act(() => {
      dismissUrlWait('other', 's1', 'id')
      dismissUrlWait('host', 's2', 'id')
    })
    expect(screen.queryByTestId('mcp-elicit')).not.toBeNull()
    if (outcome === 'complete') act(() => dismissUrlWait('host', 's1', 'id'))
    act(() => { vi.advanceTimersByTime(1) })
    expect(screen.queryByTestId('mcp-elicit')).toBeNull()
    expect(useToastStore.getState().toasts).toHaveLength(outcome === 'timeout' ? 1 : 0)
    expect(respondXai).toHaveBeenCalledTimes(1)
  })

  it.each([true, false])('only waits when a completion event is expected (%s)', (waitForCompletion) => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    try {
      const req = useChatStore.getState().xaiRequests[0]
      const url = 'https://example.test/verify'
      const params = { mode: 'url', url, serverName: 'test', elicitationId: 'url-1', waitForCompletion }
      useChatStore.setState({ xaiRequests: [{ ...req, params }] })
      render(<McpElicitCard />)
      fireEvent.click(screen.getByRole('button', { name: '接受' }))
      expect(open).toHaveBeenCalledWith(url, '_blank', 'noopener,noreferrer')
      expect(respondXai).toHaveBeenCalledWith('el-1', { outcome: 'accept' })
      expect(Boolean(urlWaitSnapshot())).toBe(waitForCompletion)
    } finally {
      open.mockRestore()
    }
  })

  it('uses the same card chrome as the question and permission cards', () => {
    const { container } = render(<McpElicitCard />)
    const card = container.querySelector('.gn-card-rise')
    expect(card).toBeTruthy()
    expect(card?.className).toContain('max-w-[640px]')
    expect(card?.className).toContain('bg-gn-bg-base')
    expect(card?.className).toContain('border-gn-cyan/50')
    expect(container.querySelector('header')?.className).toContain('bg-gn-bg-dark/60')
  })

  it('accepts a form and sends the content', () => {
    render(<McpElicitCard />)
    expect(screen.getByText('github 需要你确认')).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'a@b.c' } })
    fireEvent.click(screen.getByRole('button', { name: '接受' }))
    expect(respondXai).toHaveBeenCalledWith('el-1', {
      outcome: 'accept',
      content: { email: 'a@b.c' },
    })
  })

  it('declines without content', () => {
    render(<McpElicitCard />)
    fireEvent.click(screen.getByRole('button', { name: '拒绝' }))
    expect(respondXai).toHaveBeenCalledWith('el-1', { outcome: 'decline' })
  })
})
