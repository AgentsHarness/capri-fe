import { transport } from '../../../api/client'
import { parseTaskSnap } from '../../../api/rpc/tasks'
import { activityAccess, activityScope } from '../activity'
import { viewRuntime } from '../runtimes'
import { parseRunningSubagents, type RunningSubagentRow } from '../subagentRegistry'
import type { ChatState, SetState } from '../types'
import { applyDetachedProbe, clearTopTaskTimer, hasLiveRunningWork, setTopTaskTimer, TOP_TASK_POLL_MS, topTaskTimer } from '../topTasks'

type Read = { agents: RunningSubagentRow[]; retry?: boolean; forbidden?: boolean }

export function livePollActions(set: SetState, get: () => ChatState) {
  let pending: { scope: string; result: Promise<Read> } | undefined
  let generation = 0
  let failures = 0
  let denied: string | undefined
  const scope = () => `${generation}:${activityScope(get())}`

  async function read(sessionId: string, cwd: string, key: string): Promise<Read> {
    const access = activityAccess(get())
    if (!access.available || denied === key) return { agents: [], forbidden: true }
    if (!access.snapshot) {
      // A legacy hub omits guestActivity. Choose its read-only surface once,
      // before attempting any request. Never retry a denied snapshot here.
      const [, agents, probe] = await Promise.all([
        access.tasks && get().syncLiveTasks(sessionId),
        access.subagents ? get().syncLiveSubagents(sessionId, 'defer') : [],
        access.probe ? transport.sessionRunningTasks(sessionId, cwd).catch(() => undefined) : undefined,
      ])
      if (key === scope() && probe) {
        const ids = (probe.events ?? []).map(row => row.taskId ?? '').filter(Boolean)
        applyDetachedProbe(get, set, ids, probe.detached ?? [])
      }
      return { agents }
    }
    try {
      const data = await transport.sessionActivity(sessionId, viewRuntime(get()), cwd)
      if (key !== scope()) return { agents: [] }
      const { tasks, subagents, probe } = data
      if (access.tasks && tasks?.state === 'ok' && Array.isArray(tasks.items)) {
        const rows = tasks.items.filter(row => row?.sessionId === sessionId && typeof row.running === 'boolean')
        await get().syncLiveTasks(sessionId, rows.map(row => parseTaskSnap(row)))
      }
      if (key !== scope()) return { agents: [] }
      if (access.probe && probe?.state === 'ok' && Array.isArray(probe.items)) {
        const ids = probe.items.flatMap(row => typeof row?.taskId === 'string' && !get().activityFinished?.has(row.taskId) ? [row.taskId] : [])
        const alive = probe.complete ? ids : [...new Set([...get().runningProbeTaskIds, ...ids])]
        if (access.tasks && tasks?.state === 'ok' && tasks.complete && probe.complete && Array.isArray(data.detached)) {
          const detached = data.detached.filter(row => typeof row?.taskId === 'string' && ids.includes(row.taskId))
          // A complete positive detached verdict removes the control affordance.
          const detachedIDs = new Set(detached.map(row => row.taskId))
          if (detachedIDs.size) set({ topTasks: get().topTasks.filter(t => !detachedIDs.has(t.taskId)) })
          applyDetachedProbe(get, set, alive, detached)
        } else {
          set({ runningProbeTaskIds: alive })
        }
      }
      const liveIDs = new Set(get().runningProbeTaskIds)
      if (liveIDs.size) {
        const entries = get().entries.filter(e => e.kind !== 'bg_task' || e.running || e.status !== 'started' || !e.taskId || !liveIDs.has(e.taskId))
        if (entries.length !== get().entries.length) set({ entries })
      }
      const agents = access.subagents && subagents?.state === 'ok'
        ? parseRunningSubagents({ subagents: subagents.items }).filter(row => row.parentSessionId === sessionId)
        : []
      const retry = [access.tasks && tasks, access.subagents && subagents, access.probe && probe]
        .some(part => part !== false && (!part || part.state === 'failed' || part.state === 'ok' && !part.complete))
      return { agents, retry }
    } catch (error) {
      const status = (error as { httpStatus?: number })?.httpStatus
      if (status === 403 || status === 422) {
        if (scope() === key) denied = key
        return { agents: [], forbidden: true }
      }
      return { agents: [], retry: true }
    }
  }

  function refresh(sessionId: string, cwd: string, defer: boolean): Promise<Read> {
    const key = scope()
    if (sessionId !== get().sessionId || cwd !== (get().cwd ?? '')) return Promise.resolve({ agents: [] })
    if (pending?.scope === key) return pending.result
    const wasActive = hasLiveRunningWork(get())
    const result = read(sessionId, cwd, key).then(value => {
      if (scope() !== key) return { agents: [] }
      if (value.forbidden) {
        clearTopTaskTimer()
        return value
      }
      if (!defer && !get().historyLoading) get().applyRunningSubagents(value.agents)
      failures = value.retry ? failures + 1 : 0
      if ((!defer && hasLiveRunningWork(get()) || value.retry && failures <= 2) && topTaskTimer == null) get().startTopTaskPolling(sessionId, cwd)
      if (!defer && (!value.retry || failures > 2) && !wasActive && !hasLiveRunningWork(get())) get().stopTopTaskPolling()
      return value
    }).finally(() => {
      if (pending?.result === result) pending = undefined
    })
    pending = { scope: key, result }
    return result
  }

  return {
    prefetchRunningTasks: async (sessionId, cwd) => (await refresh(sessionId, cwd, true)).agents,
    refreshRunningTasks: async (sessionId, cwd) => {
      await refresh(sessionId, cwd, false)
    },
    startTopTaskPolling: (sessionId, cwd) => {
      clearTopTaskTimer()
      const key = scope()
      if (key === denied || !activityAccess(get()).available || typeof window === 'undefined') return
      setTopTaskTimer(window.setInterval(() => {
        if (scope() !== key) { clearTopTaskTimer(); return }
        if (!get().historyLoading) void get().refreshRunningTasks(sessionId, cwd)
      }, TOP_TASK_POLL_MS))
    },
    ensureTopTaskPolling: () => {
      const s = get()
      if (topTaskTimer == null && s.sessionId && s.cwd && hasLiveRunningWork(s)) s.startTopTaskPolling(s.sessionId, s.cwd)
    },
    stopTopTaskPolling: () => {
      generation++
      failures = 0
      pending = undefined
      clearTopTaskTimer()
    },
    dismissDetachedHint: () => set({ detachedTasks: [] }),
  } satisfies Partial<ChatState>
}
