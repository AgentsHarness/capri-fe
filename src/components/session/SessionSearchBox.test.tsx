import { runtimeInfo } from '../../test/runtime'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useChatStore } from '../../store/chat'
import { transport } from '../../api/client'
import { SessionSearchBox } from './SessionSearchBox'

vi.mock('../../api/client', () => ({ transport: { onEvent: vi.fn(), providers: { grok: { sessionSearch: vi.fn() } } } }))
afterEach(() => vi.useRealTimers())

it('matches all loaded titles and folders, scopes native hits and deduplicates by opaque ID', async () => {
  vi.useFakeTimers()
  const current = runtimeInfo('grok')
  const continueSession = vi.fn()
  useChatStore.setState({ hostId: 'h', runtimeHost: 'h', sessionId: 'opaque', conn: 'ready', runtimes: [current],
    sessions: [{ sessionId: 'opaque', runtimeId: 'grok', title: 'Alpha', cwd: '/Shared' },
      { sessionId: 'second', runtimeId: 'other', title: 'Beta', cwd: '/Shared' }], continueSession })
  render(<SessionSearchBox onActive={vi.fn()} />)
  const input = screen.getByRole('textbox')
  fireEvent.change(input, { target: { value: 'beta' } })
  expect(screen.getByText('Beta')).toBeInTheDocument()
  expect(screen.queryByText('Alpha')).toBeNull()
  fireEvent.change(input, { target: { value: '/shared' } })
  await act(() => vi.advanceTimersByTimeAsync(400))
  expect(screen.getByText('Alpha')).toBeInTheDocument()
  expect(screen.getByText('Beta')).toBeInTheDocument()
  expect(transport.providers.grok.sessionSearch).not.toHaveBeenCalled()
  vi.mocked(transport.providers.grok.sessionSearch).mockResolvedValue({ results: [{ sessionId: 'opaque', snippet: 'text' }] })
  act(() => useChatStore.setState({ runtimes: [{ ...current, capabilities: { 'grok.historySearch': true } }] }))
  await act(() => vi.advanceTimersByTimeAsync(400))
  expect(screen.getByText('Alpha')).toBeInTheDocument()
  expect(screen.getByText('text')).toBeInTheDocument()
  expect(transport.providers.grok.sessionSearch).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByText('Beta'))
  expect(continueSession).toHaveBeenCalledWith('second', '/Shared')
})
