import { runtimeInfo } from '../../test/runtime'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useChatStore } from '../../store/chat'
import { transport } from '../../api/client'
import { SessionSearchBox } from './SessionSearchBox'

vi.mock('../../api/client', () => ({ transport: { onEvent: vi.fn(), searchNativeHistory: vi.fn() } }))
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
  expect(transport.searchNativeHistory).not.toHaveBeenCalled()
  vi.mocked(transport.searchNativeHistory).mockResolvedValueOnce({
    hits: [{ runtimeId: 'grok', sessionId: 'opaque', cwd: '/Shared', summary: 'Alpha', updatedAt: '', snippet: 'text' }],
    bootstrapping: false,
  })
  act(() => useChatStore.setState({ runtimes: [{ ...current, capabilities: { nativeHistorySearch: true } }] }))
  await act(() => vi.advanceTimersByTimeAsync(400))
  expect(screen.getByText('Alpha')).toBeInTheDocument()
  expect(screen.getByText('text')).toBeInTheDocument()
  expect(transport.searchNativeHistory).toHaveBeenCalledTimes(1)
  fireEvent.click(screen.getByText('Beta'))
  expect(continueSession).toHaveBeenCalledWith('second', '/Shared')
})

it('aborts previews on host switch and ignores the old search even when the query stays the same', async () => {
  vi.useFakeTimers()
  const runtime = { ...runtimeInfo('codex'), capabilities: { nativeHistorySearch: true } }
  useChatStore.setState({ hostId: 'one', runtimeHost: 'one', sessionId: 'a', conn: 'ready', runtimes: [runtime],
    sessions: [{ sessionId: 'a', runtimeId: 'codex', title: 'Alpha', cwd: '/first' }], workspaces: [] })
  const stale = { runtimeId: 'codex', sessionId: 'a', summary: 'Alpha', cwd: '/first', updatedAt: '', snippet: 'old data' }
  let finish!: () => void
  let oldSignal: AbortSignal | undefined
  vi.mocked(transport.searchNativeHistory).mockImplementationOnce(async (_, signal, preview) => {
    oldSignal = signal
    preview?.([stale])
    await new Promise<void>(resolve => { finish = resolve })
    return { hits: [stale], bootstrapping: false }
  }).mockResolvedValueOnce({ hits: [{ ...stale, cwd: '/second', snippet: 'new data' }], bootstrapping: false })
  render(<SessionSearchBox onActive={vi.fn()} />)
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'data' } })
  await act(() => vi.advanceTimersByTimeAsync(400))
  expect(screen.getByText('old data')).toBeInTheDocument()
  act(() => useChatStore.setState({ hostId: 'two', runtimeHost: 'two', sessions: [
    { sessionId: 'a', runtimeId: 'codex', title: 'Beta', cwd: '/second' },
  ] }))
  expect(oldSignal?.aborted).toBe(true)
  expect(screen.queryByText('old data')).toBeNull()
  await act(() => vi.advanceTimersByTimeAsync(400))
  await act(async () => finish())
  expect(screen.getByText('new data')).toBeInTheDocument()
  expect(screen.queryByText('old data')).toBeNull()
})
