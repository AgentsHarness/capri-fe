// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { transport } from '../../api/client'
import { filterRunningEntries } from '../../format'
import { selectableRowIds } from './turnStatus'
import type { Activity } from '../../api/types/session.payloads.generated'
import { useChatStore } from '../chat'
import { activityAccess } from './activity'
import { runtime } from './globals'
import { handleTaskCompleted, handleTaskBackgrounded } from './tasks'
import { handleSubagentEvent } from './subagentEvent'
import { envelopeToEvents } from './envelopeParse'

vi.mock('../../api/client', () => ({
  transport: {
    sessionActivity: vi.fn(),
    onEvent: vi.fn(() => () => {}), getConnectionMode: vi.fn(() => 'local'),
    connect: vi.fn(), disconnect: vi.fn(),
  },
}))

const get = useChatStore.getState
const set = useChatStore.setState
const refresh = () => get().refreshRunningTasks('opaque', '/w')
const request = vi.mocked(transport.sessionActivity)
const source = <T = never>(items: T[] = []) => ({ state: 'ok' as const, at: 100, complete: true, items })
const snapshot = (patch: Partial<Activity> = {}): Activity => ({
  sessionId: 'opaque', runtimeId: 'worker', tasks: source(), subagents: source(), probe: source(), detached: [], ...patch,
})
const running = { taskId: 'same', sessionId: 'opaque', running: true }
const agent = { subagentId: 'same', parentSessionId: 'opaque', childSessionId: 'child', startedAtEpochMs: 50, turnCount: 3, toolCallCount: 9 }
const catalog = { id: 'worker', name: 'Worker', available: true,
  capabilities: { taskList: true, subagentList: true, taskProbe: true, taskKill: true } }

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers()
  request.mockResolvedValue(snapshot())
  set({ sessionId: 'opaque', cwd: '/w', hostId: 'h', runtimeHost: 'h', selectedHostId: 'h',
    sessions: [{ sessionId: 'opaque', cwd: '/w', runtimeId: 'worker' }], runtimes: [catalog],
    guestIdentity: undefined, historyLoading: false, workspaceEpoch: 1, viewerTask: undefined,
    topTasks: [], runningProbeTaskIds: [], detachedTasks: [], detachedHintKey: null,
    entries: [], subagentIndex: {}, subagentChildIndex: {}, subagentViews: {},
    pendingSubagentFinishes: {}, bgTaskIndex: {}, activityFinished: undefined })
})
afterEach(() => {
  get().stopTopTaskPolling()
  vi.useRealTimers()
})

describe('session activity', () => {
  it('keeps native task controls while running and merges the terminal into only its own Run', () => {
    const command = { kind: 'execute', runtimeId: 'codex', taskFold: true, title: 'build', status: 'completed', content: 'first' }
    for (const toolCallId of ['original', 'parallel']) {
      get().handleEvent({ type: 'tool_call', toolCall: { ...command, toolCallId } })
    }
    const task = { ...running, toolCallId: 'original', command: 'build' }
    handleTaskBackgrounded(get, set, task)
    const taskRow = get().bgTaskIndex.same
    expect(get().entries[2]).toMatchObject({ id: taskRow, kind: 'bg_task', running: true })
    expect(filterRunningEntries(get().entries).map(row => row.id)).toEqual([taskRow])
    expect(selectableRowIds(get().entries, new Set())).not.toContain(taskRow)
    set({ selectedId: taskRow, viewerEntryId: taskRow })
    get().syncLiveTasks('opaque', [{ ...task, running: false }])
    expect(get().entries).toHaveLength(2)
    expect(get().bgTaskIndex).toEqual({})
    expect(get().viewerEntryId).toBe(get().entries[0].id)
    expect(get().selectedId).toBe(get().entries[0].id)
    handleTaskCompleted(get, set, { ...task, failed: true, output: 'first and last' })
    get().handleEvent({ type: 'tool_call_update', toolCallUpdate: { toolCallId: 'original', status: 'completed', content: 'first' } })
    handleTaskCompleted(get, set, { ...task, output: 'short' })
    handleTaskBackgrounded(get, set, task)
    expect(get().entries).toMatchObject([
      { kind: 'tool', toolCallId: 'original', status: 'failed', raw: { status: 'failed', content: [{ content: { text: 'first and last' } }] } },
      { kind: 'tool', toolCallId: 'parallel', status: 'completed', raw: { content: 'first' } },
    ])
    expect(get().activityFinished?.has('same')).toBe(true)
    set({ viewerEntryId: undefined, selectedId: undefined })
  })

  it('retains standalone tasks across turns, with missing IDs or from other runtimes', () => {
    const command = { kind: 'execute', title: 'build', status: 'completed' }
    get().handleEvent({ type: 'tool_call', toolCall: { ...command, runtimeId: 'codex', taskFold: true, toolCallId: 'cmd' } })
    handleTaskBackgrounded(get, set, { ...running, toolCallId: 'cmd' })
    handleTaskCompleted(get, set, { taskId: 'legacy', command: 'build' })
    get().handleEvent({ type: 'tool_call', toolCall: { ...command, runtimeId: 'dsh', toolCallId: 'other' } })
    handleTaskCompleted(get, set, { taskId: 'dsh-job', toolCallId: 'other' })
    set({ entries: [...get().entries, { id: 'end', kind: 'session_event', text: 'Worked for 5s' }] })
    expect(selectableRowIds(get().entries, new Set())).toContain(get().bgTaskIndex.same)
    handleTaskCompleted(get, set, { ...running, toolCallId: 'cmd', output: 'done' })
    expect(get().entries.filter(row => row.kind === 'bg_task')).toMatchObject([
      { taskId: 'same', running: false, output: 'done' }, { taskId: 'legacy' }, { taskId: 'dsh-job' },
    ])
  })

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
    let release!: (data: Activity) => void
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
    set({ guestIdentity: { guest: { id: 'guest' } } as never })
    request.mockRejectedValueOnce({ httpStatus: 403 })
    await refresh()
    await refresh()
    expect(request).toHaveBeenCalledTimes(1)
    expect(activityAccess(get()).kill).toBe(false)
    set({ workspaceEpoch: 2 })
    await refresh()
    expect(request).toHaveBeenCalledTimes(2)
    expect(request).toHaveBeenLastCalledWith('opaque', 'worker', '/w')
  })

  it('requires a matching handshake and independently negotiated capabilities', async () => {
    for (const runtimeHost of [undefined, 'other']) {
      set({ runtimeHost })
      await refresh()
    }
    set({ runtimeHost: 'h', runtimes: [{ ...catalog, capabilities: { taskList: false } }] })
    await refresh()
    expect(request).not.toHaveBeenCalled()
    set({ runtimes: [{ ...catalog, capabilities: { taskList: true } }] })
    request.mockResolvedValueOnce(snapshot({ tasks: source([running]), subagents: source([agent]) }))
    await refresh()
    expect(get().topTasks).toHaveLength(1)
    expect(get().entries).toHaveLength(0)
    expect(activityAccess(get()).kill).toBe(false)
  })
})


describe('activity freshness and replay', () => {
  it.each(['codex', 'dsh', 'agy'])('restores a live %s result when reconnection missed the spawn', runtimeId => {
    set({ sessions: [{ sessionId: 'opaque', cwd: '/w', runtimeId }], runtimes: [{ ...catalog, id: runtimeId }] })
    const finish = { parentSessionId: 'opaque', subagentId: 'returned', startedAtEpochMs: 100,
      description: 'Reviewer', status: 'completed', output: 'Recovered result' }
    handleSubagentEvent(get, set, 'subagent_finished', { ...finish, parentSessionId: 'other' })
    expect(get().entries).toHaveLength(0)
    handleSubagentEvent(get, set, 'subagent_finished', finish)
    handleSubagentEvent(get, set, 'subagent_finished', finish)
    get().applyRunningSubagents([finish])
    expect(get().entries).toMatchObject([
      { title: 'Reviewer', status: 'completed', running: false, output: 'Recovered result' },
    ])
  })

  it.each([
    { runtimeId: 'codex', guest: false }, { runtimeId: 'agy', guest: false }, { runtimeId: 'codex', guest: true },
  ])('opens a new live turn for a resumed $runtimeId child across replay (guest=$guest)', ({ runtimeId, guest }) => {
    set({
      guestIdentity: guest ? { guest: { id: 'guest' } } as never : undefined,
      sessions: [{ sessionId: 'opaque', cwd: '/w', runtimeId }],
      runtimes: [{ ...catalog, id: runtimeId, capabilities: { ...catalog.capabilities, subagentReuse: true } }],
    })
    const canMessage = !guest && runtimeId === 'codex'
    const child = { subagentId: 'reply', parentSessionId: 'opaque', canMessage }
    handleSubagentEvent(get, set, 'subagent_spawned', child)
    handleSubagentEvent(get, set, 'subagent_finished', { ...child, status: 'cancelled' })
    runtime.historyReplayDepth++
    try { handleSubagentEvent(get, set, 'subagent_spawned', child) } finally { runtime.historyReplayDepth-- }
    get().applyRunningSubagents([child])
    expect(get().entries).toMatchObject([{ status: 'cancelled', running: false }])
    handleSubagentEvent(get, set, 'subagent_spawned', child)
    handleSubagentEvent(get, set, 'subagent_spawned', child)
    expect(get().entries).toMatchObject([{ status: 'cancelled' }, { running: true, canMessage }])
    handleSubagentEvent(get, set, 'subagent_finished', { ...child, status: 'completed' })
    expect(get().entries).toMatchObject([{ status: 'cancelled' }, { status: 'completed', running: false }])
  })

  it('shares one in-flight read between prefetch and a live refresh and keeps the newest sample per source', async () => {
    request.mockResolvedValueOnce(snapshot({ tasks: source([running]), subagents: source([agent]),
      probe: source([{ taskId: 'd' }]), detached: [{ taskId: 'd' }] }))
    await Promise.all([get().prefetchRunningTasks('opaque', '/w'), refresh()])
    expect(request).toHaveBeenCalledTimes(1)
    expect(get().entries).toMatchObject([{ subagentId: 'same', turns: 3 }])
    const entries = get().entries
    request.mockResolvedValueOnce(snapshot({
      tasks: { ...source([{ ...running, taskId: 'fresh' }]), at: 102 },
      subagents: { ...source([{ ...agent, turnCount: 1 }]), at: 90 },
      probe: { ...source(), at: 96 },
    }))
    await refresh()
    expect(get().topTasks.map(task => task.taskId)).toEqual(['same', 'fresh'])
    expect(get().entries[0]).toBe(entries[0])
    expect(get().runningProbeTaskIds).toEqual(['d'])
    expect(get().detachedTasks).toEqual([{ taskId: 'd' }])
    request.mockResolvedValueOnce(snapshot({ tasks: { ...source(), at: 104 },
      probe: { ...source([{ taskId: 'p' }, { taskId: 'p' }]), at: 104, complete: false } }))
    await refresh()
    expect(get().runningProbeTaskIds).toEqual(['d', 'p'])
    expect(get().detachedTasks).toEqual([{ taskId: 'd' }])
    request.mockResolvedValueOnce(snapshot({ tasks: { ...source(), at: 105 }, probe: { ...source(), at: 105 } }))
    await refresh()
    expect(get().runningProbeTaskIds).toEqual([])
    expect(get().detachedTasks).toEqual([])
    expect(get().topTasks.map(task => task.taskId)).toEqual(['same', 'fresh'])
  })

  it('does not resurrect a terminal registry item through repeated rows, live starts, partial probes or a later poll', async () => {
    const done = { ...running, running: false, failed: true }
    set({ viewerTask: { taskId: 'same', running: true }, runningProbeTaskIds: ['same'], detachedTasks: [{ taskId: 'same' }] })
    request.mockResolvedValueOnce(snapshot({ tasks: { ...source([running, done, running]), complete: false },
      probe: { ...source([running]), complete: false }, subagents: source([agent]) }))
    await refresh()
    handleTaskBackgrounded(get, set, { taskId: 'same', sessionId: 'opaque' })
    request.mockResolvedValueOnce(snapshot({ tasks: source([running]), probe: source([running]) }))
    await refresh()
    expect(get().topTasks).toEqual([])
    expect(get().runningProbeTaskIds).toEqual([])
    expect(get().detachedTasks).toEqual([])
    expect(get().viewerTask).toMatchObject({ completed: true, running: false, failed: true })
    expect(get().entries).toMatchObject([{ kind: 'subagent', subagentId: 'same', running: true }])
  })

  it('bounds retries for an idle partial or failed source and stops immediately for unsupported sources', async () => {
    const failed = { ...source(), state: 'failed' as const, complete: false }
    const unsupported = { ...source(), state: 'unsupported' as const, complete: false }
    request.mockResolvedValue(snapshot({ tasks: failed, probe: unsupported }))
    await refresh()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(request).toHaveBeenCalledTimes(3)
    request.mockResolvedValue(snapshot({ tasks: unsupported, probe: unsupported }))
    await refresh()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(request).toHaveBeenCalledTimes(4)
    request.mockResolvedValue(snapshot({ subagents: { ...source(), complete: false } }))
    await refresh()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(request).toHaveBeenCalledTimes(7)
  })

  it('does not use the child history ID as a cancellation ID or accept ambiguous parent bindings', () => {
    for (const fields of [
      { childSessionId: 'child' },
      { ...agent, childSessionId: 'opaque' },
      { ...agent, parent_session_id: 'other' },
      { ...agent, child_session_id: 'other' },
    ]) handleSubagentEvent(get, set, 'subagent_spawned', fields)
    expect(get().entries).toEqual([])
    expect(get().subagentChildIndex).toEqual({})
    handleSubagentEvent(get, set, 'subagent_spawned', agent)
    expect(get().entries).toMatchObject([{ kind: 'subagent', turns: 3, toolCalls: 9, startedAt: 50 }])
    handleSubagentEvent(get, set, 'subagent_progress', { ...agent, turnCount: 5 })
    get().applyRunningSubagents([agent])
    handleSubagentEvent(get, set, 'subagent_finished', { ...agent, childSessionId: 'other', status: 'failed' })
    expect(get().entries).toMatchObject([{ kind: 'subagent', turns: 5, running: true }])
    handleSubagentEvent(get, set, 'subagent_finished', { ...agent, status: 'cancelled', turnCount: 6, durationMs: 5000 })
    handleSubagentEvent(get, set, 'subagent_progress', { subagent_id: 'same', turn_count: 8, duration_ms: 9000 })
    expect(get().entries).toMatchObject([{ kind: 'subagent', turns: 6, status: 'cancelled', durationMs: 5000, running: false }])
  })

  it.each(['driver', 'native'])('keeps opaque IDs and failures consistent across live and replay for %s updates', carrier => {
    const taskId = 'id-'.repeat(40)
    const task = carrier === 'driver' ? { taskId, sessionId: 'opaque', command: 'check', failed: true, running: false }
      : { task_snapshot: { task_id: taskId, command: 'check', explicitly_killed: true } }
    const update = { sessionUpdate: 'task_completed', ...task }
    const [replayed] = envelopeToEvents({ method: 'session/update', params: { sessionId: 'opaque', update } })
    expect(replayed).toMatchObject({ type: 'task_lifecycle', taskId, failed: true, command: 'check' })
    get().handleEvent({ type: 'task_completed', sessionId: 'opaque', update } as never)
    expect(get().entries).toMatchObject([{ kind: 'bg_task', taskId, status: 'failed', running: false }])
    handleTaskCompleted(get, set, { task_snapshot: { task_id: 'foreign', owner_session_id: 'other' } })
    expect(get().activityFinished).toEqual(new Set([taskId]))
  })
})
