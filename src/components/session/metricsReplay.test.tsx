import { CAPABILITY_VERSION } from '../../api/types/session.generated'
import { act, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { transport } from '../../api/client'
import type { AcpEvent } from '../../api/types'
import { useChatStore } from '../../store/chat'
import { finalizeTurn } from '../../store/chat/turnLifecycle'
import { useUiStore } from '../../store/ui'
import { SessionStatsBar } from './SessionStatsBar'
import { SessionUsageModal } from './SessionUsageModal'
import { SessionInfoModal } from './SessionInfoModal'
import { UsageModal } from './UsageModal'

const { getState: get, setState: set } = useChatStore
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers() })

it('replays the same 100 ms reads, live calls, terminal, compact, switch, reconnect and panels', async () => {
  // Only set this flag when copying the fixture into the pre-change checkout.
  const baseline = import.meta.env.VITE_METRICS_BASELINE === '1'
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-12-01T00:00:00Z'))
  const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
  const rows = ['a', 'b'].map(sessionId => ({ sessionId, cwd: '/repo', title: sessionId, runtimeId: 'example' }))
  const runtimes = [{ capabilityVersion: CAPABILITY_VERSION, id: 'example', name: 'Example', available: true,
    capabilities: { sessionStats: true, sessionUsage: true, sessionInfo: true, contextUsage: true, compact: true } }]
  set({ hostId: 'h', runtimeHost: 'h', selectedHostId: 'h', sessions: rows, runtimes, conn: 'ready', sessionId: 'a', cwd: '/repo',
    loadHistory: vi.fn().mockResolvedValue(undefined), refreshGitInfo: vi.fn().mockResolvedValue(undefined) })
  let phase = 'idle'
  let calls = 0
  const counts: Record<string, Record<string, number>> = {}
  function read<T>(path: string, data: T) {
    const row = counts[phase] ??= {}
    row[path] = (row[path] ?? 0) + 1
    return new Promise<T>(resolve => setTimeout(() => resolve(data), 100))
  }
  const snapshot = () => ({ turns: 1, steps: 0, llmDurationMs: 0, cacheHitRate: 0, inputTokens: calls * 10,
    outputTokens: calls * 2, cachedReadTokens: 0, totalTokens: calls * 12, modelCalls: calls, usageSeq: calls })
  vi.spyOn(transport, 'sessionStats').mockImplementation(() => read('session-stats', snapshot()))
  vi.spyOn(transport, 'listSessions').mockImplementation(() => read('sessions', { sessions: rows }))
  vi.spyOn(transport, 'usageReport').mockImplementation(() => read('usage-report', { sessions: 1, total: { ...snapshot(), totalTokens: 180, inputTokens: 150, outputTokens: 30, modelCalls: 15 } }))
  vi.spyOn(transport.providers.grok, 'billing').mockImplementation(() => read('billing', {}))
  vi.spyOn(transport, 'sessionUsage').mockImplementation(() => read('session/usage', snapshot()))
  vi.spyOn(transport, 'sessionInfo').mockImplementation(() => read('session-info', { ...rows[1], busy: false, hostId: 'h', hostName: 'test' }))
  vi.spyOn(transport, 'sessionInfoExt').mockImplementation(() => read('session/info', { turns: 1 }))
  vi.spyOn(transport, 'status').mockImplementation(() => read('status', { ready: true, hostId: 'h' }))
  const view = render(<><SessionStatsBar /><SessionUsageModal /><UsageModal /><SessionInfoModal /></>)
  await advance(60000)
  phase = 'live'
  act(() => set({ conn: 'busy', turnStartedAt: Date.now() }))
  for (let i = 0; i < 15; i++) {
    await advance(4000)
    calls++
    act(() => get().handleEvent({ type: 'usage', sessionId: 'a', used: calls, size: 1000, seq: calls, usageSeq: calls,
      usage: { inputTokens: 10, outputTokens: 2, totalTokens: 12, modelCalls: 1 } } as AcpEvent))
  }
  if (!baseline) expect(get().sessionStats?.totalTokens).toBe(180)
  phase = 'end'
  act(() => finalizeTurn(set, get, 'end_turn'))
  await advance(1000)
  expect(get().sessionStats?.totalTokens).toBe(180)
  phase = 'compact'
  act(() => get().handleEvent({ type: 'auto_compact_completed', sessionId: 'a', update: { sessionUpdate: 'auto_compact_completed', reason: 'manual' } } as unknown as AcpEvent))
  await advance(1000)
  phase = 'switch'
  calls = 0
  act(() => {
    set({ sessionId: 'b', sessionStats: undefined })
    void get().refreshSessionStats()
  })
  await advance(1000)
  phase = 'reconnect'
  act(() => {
    set({ conn: 'connecting' })
    get().handleEvent({ type: 'hello', capabilityVersion: CAPABILITY_VERSION, hostId: 'h', ready: true, runtimes,
      roster: rows.map(row => ({ ...row, busy: false, awaitingInput: false, state: 'idle' })) })
    for (let i = 0; i < 4; i++) void get().refreshSessions()
  })
  await advance(1000)
  phase = 'panels'
  for (let i = 0; i < 3; i++) {
    for (const kind of ['usage', 'session-usage', 'session-info'] as const) {
      act(() => useUiStore.setState({ overlay: { kind } }))
      await advance(200)
      act(() => useUiStore.setState({ overlay: null }))
    }
  }
  view.unmount()
  expect(counts).toEqual(baseline ? {
    idle: { 'session-stats': 1 }, live: { 'session-stats': 12 }, end: { 'session-stats': 1 },
    compact: { 'session-stats': 1 }, switch: { 'session-stats': 2 }, reconnect: { 'session-stats': 1, sessions: 4 },
    panels: { 'session/usage': 3, 'usage-report': 3, billing: 3, 'session-info': 3, 'session/info': 3, status: 3 },
  } : {
    idle: { 'session-stats': 1 }, end: { 'session-stats': 1 },
    compact: { 'session-stats': 1 }, switch: { 'session-stats': 1 }, reconnect: { 'session-stats': 1, sessions: 2 },
    panels: { 'session/usage': 1, 'usage-report': 1 },
  })
  expect(get().sessionId).toBe('b')
})
