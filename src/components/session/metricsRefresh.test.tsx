import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { transport } from '../../api/client'
import type { AcpEvent, SessionStats } from '../../api/types'
import { useChatStore } from '../../store/chat'
import { reportAllowed, statsScope } from '../../store/chat/metrics'
import { sessionCapability } from '../../store/chat/runtimes'
import { SessionStatsBar } from './SessionStatsBar'

const { getState: get, setState: set } = useChatStore
const catalog = { id: 'sample', name: 'Sample', available: true, capabilityVersion: 4, capabilities: { sessionStats: true } }
function snapshot(totalTokens = 12, usageSeq = 0): SessionStats {
  return { turns: 1, steps: 0, llmDurationMs: 2, cacheHitRate: 0, inputTokens: totalTokens - 2,
    outputTokens: 2, totalTokens, modelCalls: 1, cachedReadTokens: 0, usageSeq, costUsd: 0, context: { used: 5, size: 100 } }
}
function deferred() {
  let resolve!: (stats: SessionStats) => void
  let reject!: (error: Error) => void
  const promise = new Promise<SessionStats>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
const event = (ev: AcpEvent) => act(() => get().handleEvent(ev))
beforeEach(() => {
  vi.useFakeTimers()
  set({ ...useChatStore.getInitialState(), conn: 'ready', hostId: 'h', runtimeHost: 'h', selectedHostId: 'h',
    sessionId: 'a', cwd: '/repo', sessions: ['a', 'b'].map(sessionId => ({ sessionId, runtimeId: 'sample' })),
    runtimes: [catalog], workspaceEpoch: 1, guestIdentity: undefined, lastUsageEvent: undefined, lastUsageSeq: undefined,
    sessionStats: undefined, statsScopeKey: undefined, statsFreshAt: undefined, statsReadAt: undefined, statsFailed: false,
    turnStartedAt: undefined, usage: undefined, historyLoading: false })
})
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

it('joins concurrent reads and repeats once for corrections even if the in-flight read failed', async () => {
  const slow = deferred()
  const read = vi.spyOn(transport, 'sessionStats').mockReturnValueOnce(slow.promise).mockResolvedValue(snapshot(84))
  const refresh = get().refreshSessionStats
  const pending = Promise.all([refresh(), refresh(), refresh('correct'), refresh('correct')])
  expect(read).toHaveBeenCalledTimes(1)
  slow.reject(new Error('timeout'))
  await pending
  expect(read).toHaveBeenCalledTimes(2)
  expect(get().sessionStats?.totalTokens).toBe(84)
  expect(get().statsFailed).toBe(false)
})

it('aborts A→B→A and a previous connection, ignoring late replies even if transport ignores abort', async () => {
  const calls = [deferred(), deferred(), deferred(), deferred()]
  let index = 0
  const read = vi.spyOn(transport, 'sessionStats').mockImplementation(() => calls[index++].promise)
  const view = render(<SessionStatsBar />)
  for (const id of ['b', 'a']) act(() => set({ sessionId: id }))
  act(() => set({ workspaceEpoch: 2 }))
  expect(read.mock.calls.map(([id]) => id)).toEqual(['a', 'b', 'a', 'a'])
  for (const [, , signal] of read.mock.calls.slice(0, 3)) expect(signal?.aborted).toBe(true)
  await act(async () => { calls[3].resolve(snapshot(42)) })
  await act(async () => { for (const old of calls.slice(0, 3)) old.resolve(snapshot(999)) })
  expect(get().sessionStats?.totalTokens).toBe(42)
  expect(screen.getByText(/输入 40 tok/)).toBeInTheDocument()
  view.unmount()
})

it('deduplicates history and live deltas, keeps real zero, and corrects a gap and terminal pair', async () => {
  const read = vi.spyOn(transport, 'sessionStats').mockResolvedValueOnce(snapshot()).mockResolvedValue(snapshot(27, 3))
  await get().refreshSessionStats()
  set({ conn: 'busy', turnStartedAt: Date.now() })
  const delta = { type: 'usage', sessionId: 'a', seq: 4, usageSeq: 1, used: 0, size: 100,
    usage: { inputTokens: 4, outputTokens: 1, modelCalls: 1, costUsdTicks: 0, cachedReadTokens: 2, reasoningTokens: 1 } } as const
  event(delta)
  event({ ...delta, seq: 5, used: 81 })
  event({ ...delta, msgSeq: 6, usageSeq: 2, used: 99 })
  expect(get().usage?.used).toBe(0)
  expect(get().sessionStats).toMatchObject({ totalTokens: 17, modelCalls: 2, costUsd: 0, cachedReadTokens: 2, reasoningTokens: 1 })
  event({ ...delta, seq: 7, usageSeq: 3, used: null })
  expect(get().usage?.used).toBeUndefined()
  expect(get().sessionStats?.totalTokens).toBe(17)
  event({ type: 'turn_completed', sessionId: 'a', stopReason: 'end_turn' })
  event({ type: 'done', sessionId: 'a', stopReason: 'end_turn' })
  await advance(0)
  expect(read).toHaveBeenCalledTimes(2)
  expect(get().sessionStats?.totalTokens).toBe(27)
})

it('refreshes legacy totals after 15 seconds of missing deltas and stops when hidden, offline or unmounted', async () => {
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const read = vi.spyOn(transport, 'sessionStats').mockResolvedValue({ ...snapshot(), usageSeq: undefined })
  const view = render(<SessionStatsBar />)
  await advance(0)
  act(() => set({ conn: 'busy', turnStartedAt: Date.now() }))
  await advance(14999)
  event({ type: 'usage', sessionId: 'a', used: 0, usage: { totalTokens: 999 } })
  expect(read).toHaveBeenCalledTimes(1)
  expect(get().sessionStats?.totalTokens).toBe(12)
  await advance(1)
  expect(read).toHaveBeenCalledTimes(2)
  const show = (value: DocumentVisibilityState) => act(() => {
    visibility.mockReturnValue(value)
    document.dispatchEvent(new Event('visibilitychange'))
  })
  show('hidden')
  await advance(60000)
  expect(read).toHaveBeenCalledTimes(2)
  show('visible')
  await advance(0)
  act(() => set({ conn: 'connecting' }))
  await advance(60000)
  expect(read).toHaveBeenCalledTimes(3)
  act(() => set({ conn: 'busy', workspaceEpoch: 2 }))
  await advance(0)
  view.unmount()
  await advance(60000)
  expect(read).toHaveBeenCalledTimes(4)
})

it('drops the old window on a compact terminal without a start or a replacement snapshot', async () => {
  vi.spyOn(transport, 'sessionStats').mockResolvedValue({ ...snapshot(), context: undefined })
  set({ usage: { used: 87, size: 100 } })
  event({ type: 'auto_compact_completed', sessionId: 'a', update: { sessionUpdate: 'auto_compact_completed', tokens_after: 7 } } as unknown as AcpEvent)
  await advance(0)
  expect(get().usage).toEqual({ size: 100 })
})

it('requires the selected catalog, honors false before v4, and only permits a pinned guest read', () => {
  for (const runtimeHost of [undefined, 'other']) {
    set({ runtimeHost })
    expect(statsScope(get())).toBeUndefined()
  }
  set({ runtimeHost: 'h', runtimes: [{ ...catalog, capabilities: {} }] })
  expect(statsScope(get())).toBeUndefined()
  set({ runtimes: [{ ...catalog, capabilityVersion: 1, capabilities: {} }] })
  expect(statsScope(get())).toBeTruthy()
  expect(sessionCapability(get(), 'billing')).toBe(false)
  set({ runtimes: [{ ...catalog, capabilityVersion: 1, capabilities: { sessionStats: false } }] })
  expect(statsScope(get())).toBeUndefined()
  const sessions = [{ hostId: 'h', sessionId: 'a', cwd: '/repo', title: 'a', hostName: 'H' }]
  set({ guestIdentity: { role: 'guest', guest: { id: 'g', label: 'G', expiresAt: 0 }, sessions }, guestSessions: sessions, runtimes: undefined })
  expect(statsScope(get())).toBeTruthy()
  expect(reportAllowed(get())).toBe(false)
  set({ cwd: '/other' })
  expect(statsScope(get())).toBeUndefined()
})

it('keeps a newer window while the opening snapshot is still in flight and catches up the total', async () => {
  const slow = deferred()
  const read = vi.spyOn(transport, 'sessionStats').mockReturnValueOnce(slow.promise)
    .mockResolvedValue({ ...snapshot(17, 1), context: { used: 0, size: 100 } })
  const pending = get().refreshSessionStats()
  event({ type: 'usage', sessionId: 'a', usageSeq: 1, used: 0, size: 100, usage: { inputTokens: 4, outputTokens: 1 } })
  slow.resolve(snapshot())
  await pending
  expect(read).toHaveBeenCalledTimes(2)
  expect(get().usage?.used).toBe(0)
  expect(get().sessionStats?.totalTokens).toBe(17)
})

it('retries a failed idle read once and leaves a healthy idle session alone', async () => {
  const read = vi.spyOn(transport, 'sessionStats').mockRejectedValueOnce(new Error('offline')).mockResolvedValue(snapshot())
  const view = render(<SessionStatsBar />)
  await advance(0)
  await advance(15000)
  expect(get().sessionStats?.totalTokens).toBe(12)
  await advance(60000)
  expect(read).toHaveBeenCalledTimes(2)
  view.unmount()
})
