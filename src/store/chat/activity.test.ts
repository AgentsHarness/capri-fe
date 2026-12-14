// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { transport } from '../../api/client'
import type { ActivitySnapshot } from '../../api/rpc/tasks'
import { useChatStore } from '../chat'
import { activityAccess } from './activity'
import { runtime } from './globals'
import { handleTaskCompleted, handleTaskBackgrounded } from './tasks'
import { handleSubagentEvent } from './subagentEvent'

vi.mock('../../api/client', () => ({
  transport: {
    sessionActivity: vi.fn(), listTasks: vi.fn(async () => []),
    subagentListRunning: vi.fn(async () => ({ subagents: [] })),
    sessionRunningTasks: vi.fn(async () => ({ events: [] })),
    onEvent: vi.fn(() => () => {}), getConnectionMode: vi.fn(() => 'local'),
    connect: vi.fn(), disconnect: vi.fn(),
  },
}))

const get = useChatStore.getState
const set = useChatStore.setState
const refresh = () => get().refreshRunningTasks('opaque', '/w')
const request = vi.mocked(transport.sessionActivity)
const source = (items: Record<string, unknown>[] = []) => ({ state: 'ok' as const, at: 100, complete: true, items })
const snapshot = (patch: Partial<ActivitySnapshot> = {}): ActivitySnapshot => ({
  sessionId: 'opaque', runtimeId: 'worker', tasks: source(), subagents: source(), probe: source(), detached: [], ...patch,
})
const running = { taskId: 'same', sessionId: 'opaque', running: true }
const agent = { subagentId: 'same', parentSessionId: 'opaque', childSessionId: 'child', startedAtEpochMs: 50, turnCount: 3, toolCallCount: 9 }
const catalog = { id: 'worker', name: 'Worker', available: true, capabilityVersion: 8,
  capabilities: { taskList: true, subagentList: true, taskProbe: true, taskKill: true } }

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  request.mockResolvedValue(snapshot())
  set({ sessionId: 'opaque', cwd: '/w', hostId: 'h', runtimeHost: 'h', selectedHostId: 'h',
    sessions: [{ sessionId: 'opaque', cwd: '/w', runtimeId: 'worker' }], runtimes: [catalog],
    guestIdentity: undefined, guestActivity: undefined, historyLoading: false, workspaceEpoch: 1,
    topTasks: [], runningProbeTaskIds: [], detachedTasks: [], detachedHintKey: null,
    entries: [], subagentIndex: {}, subagentChildIndex: {}, subagentViews: {},
    pendingSubagentFinishes: {}, bgTaskIndex: {}, activityFinished: undefined })
})
afterEach(() => {
  get().stopTopTaskPolling()
  vi.useRealTimers()
})

describe('session activity', () => {
  it('coalesces readers and independently merges partial sources and recovery', async () => {
    request.mockResolvedValueOnce(snapshot({ tasks: source([running, { ...running, sessionId: 'other', taskId: 'foreign' }]),
      subagents: source([agent]), probe: source([{ taskId: 'd' }]), detached: [{ taskId: 'd', pid: 42 }] }))
    await Promise.all([refresh(), refresh(), refresh()])
    expect(request).toHaveBeenCalledTimes(1)
    expect(request).toHaveBeenCalledWith('opaque', 'worker', '/w')
    expect(get().topTasks.map(t => t.taskId)).toEqual(['same'])
    expect(get().entries).toMatchObject([{ kind: 'subagent', running: true, startedAt: 50, turns: 3, toolCalls: 9 }])
    expect(get().detachedTasks).toMatchObject([{ taskId: 'd', pid: 42 }])
    request.mockResolvedValueOnce(snapshot({ tasks: { ...source(), state: 'failed', complete: false }, subagents: source([{ ...agent, turnCount: 4 }]) }))
    await refresh()
    expect(get().topTasks).toHaveLength(1)
    expect(get().entries).toMatchObject([{ running: true, turns: 4 }])
    expect(get().detachedTasks).toHaveLength(1)
    request.mockResolvedValueOnce(snapshot({ tasks: source([{ ...running, running: false }]) }))
    await refresh()
    expect(get().topTasks).toHaveLength(0)
    expect(get().detachedTasks).toHaveLength(0)
    expect(get().entries).toMatchObject([{ running: true }])
  })

  it('honors task and child terminals over a delayed running response', async () => {
    let release!: (data: ActivitySnapshot) => void
    request.mockReturnValueOnce(new Promise(resolve => { release = resolve }))
    const inFlight = refresh()
    handleTaskCompleted(get, set, { task_snapshot: { task_id: 'same', failed: true } })
    handleSubagentEvent(get, set, 'subagent_finished', { subagent_id: 'same', status: 'completed' })
    release(snapshot({ tasks: source([running]), subagents: source([agent]), probe: source([running]), detached: [running] }))
    await inFlight
    expect(get().topTasks).toEqual([])
    expect(get().runningProbeTaskIds).toEqual([])
    expect(get().detachedTasks).toEqual([])
    expect(get().entries).toMatchObject([{ kind: 'bg_task', status: 'failed', running: false }])
    handleSubagentEvent(get, set, 'subagent_spawned', { subagent_id: 'same', child_session_id: 'child' })
    expect(get().entries[1]).toMatchObject({ kind: 'subagent', status: 'completed', running: false })
  })

  it('stops when idle, restarts with an event and discards a previous visit', async () => {
    await refresh()
    await vi.advanceTimersByTimeAsync(22000)
    expect(request).toHaveBeenCalledTimes(1)
    handleTaskBackgrounded(get, set, { task_id: 'live' })
    get().ensureTopTaskPolling()
    await vi.advanceTimersByTimeAsync(10000)
    expect(request).toHaveBeenCalledTimes(2)
    handleTaskCompleted(get, set, { task_snapshot: { task_id: 'live' } })
    await vi.advanceTimersByTimeAsync(30000)
    expect(request).toHaveBeenCalledTimes(3)
    request.mockResolvedValueOnce(snapshot({ tasks: source([running]) }))
    const stale = refresh()
    runtime.sessionSwitchGen += 2
    await stale
    expect(get().topTasks).toEqual([])
  })

  it('chooses one chain and never downgrades a denied request', async () => {
    set({ guestIdentity: { guest: { id: 'guest' } } as never, guestActivity: true })
    request.mockRejectedValueOnce({ httpStatus: 403 })
    await refresh()
    await refresh()
    expect(request).toHaveBeenCalledTimes(1)
    expect(transport.listTasks).not.toHaveBeenCalled()
    expect(activityAccess(get()).kill).toBe(false)
    set({ guestActivity: undefined, workspaceEpoch: 2 })
    await refresh()
    expect(request).toHaveBeenCalledTimes(1)
    for (const rpc of [transport.listTasks, transport.sessionRunningTasks, transport.subagentListRunning]) expect(rpc).toHaveBeenCalledTimes(1)
  })

  it('requires a matching handshake and independently negotiated capabilities', async () => {
    for (const runtimeHost of [undefined, 'other']) {
      set({ runtimeHost })
      await refresh()
    }
    set({ runtimeHost: 'h', runtimes: [{ ...catalog, capabilities: { taskList: false } }] })
    await refresh()
    expect(request).not.toHaveBeenCalled()
    expect(transport.listTasks).not.toHaveBeenCalled()
    set({ runtimes: [{ ...catalog, capabilities: { taskList: true } }] })
    request.mockResolvedValueOnce(snapshot({ tasks: source([running]), subagents: source([agent]) }))
    await refresh()
    expect(get().topTasks).toHaveLength(1)
    expect(get().entries).toHaveLength(0)
    expect(activityAccess(get()).kill).toBe(false)
  })
})
