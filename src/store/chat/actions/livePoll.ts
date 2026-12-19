import { paneOf } from '../../paneScope'
import { activityAccess, activityScope } from '../activity'
import { viewRuntime } from '../runtimes'
import type { ActivitySource, ActivitySubagent } from '../../../api/types/session.payloads.generated'
import type { ChatState, SetState } from '../types'
import { applyDetachedProbe, hasLiveRunningWork, taskPollFor, TOP_TASK_POLL_MS } from '../topTasks'

type Read = { agents: ActivitySubagent[]; retry?: boolean; forbidden?: boolean }
type SourceKey = 'tasks' | 'subagents' | 'probe'

function shouldRetry(source: ActivitySource<unknown> | undefined): boolean {
  return source?.state === 'failed' || (source?.state === 'ok' && !source.complete)
}

export function livePollActions(set: SetState, get: () => ChatState) {
  const { transport } = paneOf(get)
  const poll = taskPollFor(get)
  let pending: { scope: string; result: Promise<Read>; apply: boolean } | undefined
  let generation = 0
  let failures = 0
  let lastScope: string | undefined
  let lastAt: Partial<Record<SourceKey, number>> = {}
  let denied: string | undefined
  const scope = () => `${generation}:${activityScope(get())}`

  async function read(sessionId: string, cwd: string, key: string): Promise<Read> {
    const access = activityAccess(get())
    if (!access.available || denied === key) return { agents: [], forbidden: true }
    try {
      const data = await transport.sessionActivity(sessionId, viewRuntime(get()), cwd)
      if (key !== scope()) return { agents: [] }
      // Sources finish independently. An older probe cannot withdraw a newer
      // hint, even if this response also contains fresh registry progress.
      const current = activityAccess(get())
      function fresh<T>(name: SourceKey, part: ActivitySource<T>): ActivitySource<T> | undefined {
        if (!access[name] || !current[name]) return
        if (part.at > 0 && part.at < (lastAt[name] ?? 0)) return
        if (part.at > 0) lastAt[name] = part.at
        return part
      }
      const tasks = fresh('tasks', data.tasks)
      const subagents = fresh('subagents', data.subagents)
      const probe = fresh('probe', data.probe)
      if (tasks?.state === 'ok') get().syncLiveTasks(sessionId, tasks.items)
      if (key !== scope()) return { agents: [] }
      if (probe?.state === 'ok') {
        const state = get()
        const alive = new Set(probe.complete ? [] : state.runningProbeTaskIds)
        for (const row of probe.items) alive.add(row.taskId)
        for (const id of state.activityFinished ?? []) alive.delete(id)
        if (tasks?.state === 'ok' && tasks.complete && probe.complete && data.detached) {
          const owned = new Set(tasks.items.map(task => task.taskId))
          const detached = data.detached.filter(row => alive.has(row.taskId) && !owned.has(row.taskId))
          const detachedIDs = new Set(detached.map(row => row.taskId))
          if (state.topTasks.some(task => detachedIDs.has(task.taskId))) {
            set({ topTasks: state.topTasks.filter(task => !detachedIDs.has(task.taskId)) })
          }
          applyDetachedProbe(get, set, [...alive], detached)
        } else if (alive.size !== state.runningProbeTaskIds.length || state.runningProbeTaskIds.some(id => !alive.has(id))) {
          set({ runningProbeTaskIds: [...alive] })
        }
        if (alive.size) {
          const entries = get().entries.filter(e => e.kind !== 'bg_task' || e.running || e.status !== 'started' || !e.taskId || !alive.has(e.taskId))
          if (entries.length !== get().entries.length) set({ entries })
        }
      }
      const agents = subagents?.state === 'ok'
        ? subagents.items.filter(row => row.parentSessionId === sessionId && row.childSessionId !== sessionId)
        : []
      return { agents, retry: [tasks, subagents, probe].some(shouldRetry) }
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
    if (pending?.scope === key) {
      if (!defer) pending.apply = true
      return pending.result
    }
    if (lastScope !== key) {
      lastScope = key
      lastAt = {}
      failures = 0
    }
    const wasActive = hasLiveRunningWork(get())
    const result = read(sessionId, cwd, key).then(value => {
      if (scope() !== key) return { agents: [] }
      if (value.forbidden) {
        poll.clearTopTaskTimer()
        return value
      }
      const apply = pending?.apply && !get().historyLoading
      if (apply) get().applyRunningSubagents(value.agents)
      failures = value.retry ? failures + 1 : 0
      const retry = value.retry && failures <= 2
      const active = hasLiveRunningWork(get())
      if ((apply && active || retry) && poll.timer == null) get().startTopTaskPolling(sessionId, cwd)
      if (apply && !retry && !wasActive && !active) get().stopTopTaskPolling()
      return value
    }).finally(() => {
      if (pending?.result === result) pending = undefined
    })
    pending = { scope: key, result, apply: !defer }
    return result
  }

  return {
    prefetchRunningTasks: async (sessionId, cwd) => (await refresh(sessionId, cwd, true)).agents,
    refreshRunningTasks: async (sessionId, cwd) => {
      await refresh(sessionId, cwd, false)
    },
    startTopTaskPolling: (sessionId, cwd) => {
      if (sessionId !== get().sessionId || cwd !== get().cwd) return
      poll.clearTopTaskTimer()
      const key = scope()
      if (key === denied || !activityAccess(get()).available || typeof window === 'undefined') return
      poll.setTopTaskTimer(window.setInterval(() => {
        if (scope() !== key) { poll.clearTopTaskTimer(); return }
        if (!get().historyLoading) void get().refreshRunningTasks(sessionId, cwd)
      }, TOP_TASK_POLL_MS))
    },
    ensureTopTaskPolling: () => {
      const s = get()
      if (poll.timer == null && s.sessionId && s.cwd && hasLiveRunningWork(s)) s.startTopTaskPolling(s.sessionId, s.cwd)
    },
    stopTopTaskPolling: () => {
      generation++
      failures = 0
      pending = undefined
      poll.clearTopTaskTimer()
    },
    dismissDetachedHint: () => set({ detachedTasks: [] }),
  } satisfies Partial<ChatState>
}
