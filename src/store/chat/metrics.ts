import { paneOf } from '../paneScope'
import type { AgentDisplay } from '../../api/types/session.payloads.generated'
import type { AcpEvent, SessionStats } from '../../api/types'
import { activeContextWindow } from './model'
import { activeModel } from './modelCatalog'
import { sessionCapability, viewRuntime } from './runtimes'
import type { ChatState, SetState } from './types'
import { workspaceScope } from './workspace'

function positiveSize(value?: number | null): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : undefined
}

export function reportAllowed(s: ChatState) {
  return !s.guestIdentity && !!s.hostId && s.runtimeHost === s.hostId &&
    (!s.selectedHostId || s.selectedHostId === s.hostId) && (s.conn === 'ready' || s.conn === 'busy')
}

export function statsScope(s: ChatState) {
  if (!s.sessionId || !s.cwd || s.newSessionPending || !sessionCapability(s, 'sessionStats')) return
  if (s.guestIdentity) {
    if (s.conn !== 'ready' && s.conn !== 'busy') return
    const allowed = s.guestSessions.some(item => item.hostId === s.hostId && item.sessionId === s.sessionId && item.cwd === s.cwd)
    return allowed ? JSON.stringify([s.guestIdentity.guest.id, workspaceScope(s)]) : undefined
  }
  if (reportAllowed(s)) return workspaceScope(s)
}

export type MetricsState = {
  compactWindow?: { before: ChatState['usage'] }
  statsFreshAt?: number
  statsScopeKey?: string
  statsReadAt?: number
  statsFailed?: boolean
  lastUsageEvent?: number
  lastUsageSeq?: number
  metricsRevision?: number
  deviceAgent?: AgentDisplay
}

type UsageEvent = Extract<AcpEvent, { type: 'usage' }>

// Only sequenced deltas following an exact snapshot may advance cumulative
// totals. Legacy turn totals and historical envelopes only supply context.
function addCall(stats: SessionStats, ev: UsageEvent): SessionStats | undefined {
  const d = ev.usage
  if (!d || stats.usageSeq == null || ev.usageSeq !== stats.usageSeq + 1) return
  const count = (x: unknown) => typeof x === 'number' && Number.isFinite(x) && x >= 0 ? x : undefined
  const input = count(d.inputTokens)
  const output = count(d.outputTokens)
  if (input == null || output == null) return
  const inputTokens = stats.inputTokens + input
  const cachedReadTokens = stats.cachedReadTokens + (count(d.cachedReadTokens) ?? 0)
  const ticks = count(d.costUsdTicks)
  return {
    ...stats, usageSeq: ev.usageSeq, inputTokens, cachedReadTokens,
    outputTokens: stats.outputTokens + output,
    totalTokens: stats.totalTokens + (count(d.totalTokens) ?? input + output),
    cacheCreationTokens: (stats.cacheCreationTokens ?? 0) + (count(d.cacheCreationTokens) ?? 0),
    reasoningTokens: (stats.reasoningTokens ?? 0) + (count(d.reasoningTokens) ?? 0),
    modelCalls: stats.modelCalls + (count(d.modelCalls) ?? 0),
    llmDurationMs: stats.llmDurationMs + (count(d.apiDurationMs) ?? 0),
    cacheHitRate: inputTokens ? Math.min(1, cachedReadTokens / inputTokens) : 0,
    costUsd: ticks != null && (stats.costUsd != null || (stats.modelCalls === 0 && stats.totalTokens === 0))
      ? (stats.costUsd ?? 0) + ticks / 1e10 : undefined,
    costEstimated: stats.costEstimated || d.costEstimated === true,
  }
}

export function applyUsage(s: ChatState, ev: UsageEvent): Partial<ChatState> {
  if (!s.guestIdentity && ev.runtimeId && ev.runtimeId !== viewRuntime(s)) return {}
  const replay = ev.msgSeq != null || (!ev.sessionId && (s.historyLoading || s.historyLoadingMore))
  if (replay && s.statsScopeKey != null && s.statsScopeKey === statsScope(s)) return {}
  if (!replay && ev.seq != null && ev.seq <= (s.lastUsageEvent ?? -1)) return {}
  const base = s.statsScopeKey != null && s.statsScopeKey === statsScope(s) ? s.sessionStats : undefined
  if (!replay && ev.usageSeq != null && ev.usageSeq <= Math.max(base?.usageSeq ?? -1, s.lastUsageSeq ?? -1)) return {}
  const patch: Partial<ChatState> = {}
  if (ev.used !== undefined || ev.size != null) {
    const nextSize = positiveSize(ev.size) ?? positiveSize(s.usage?.size) ?? activeContextWindow(activeModel(s))
    patch.usage = { used: ev.used === null ? undefined : ev.used ?? s.usage?.used, size: nextSize }
    if (ev.used === null) patch.sessionStatus = undefined
    else if (s.sessionStatus && (patch.usage.used !== s.usage?.used || patch.usage.size !== s.usage?.size)) {
      patch.sessionStatus = {
        ...s.sessionStatus,
        contextTokens: patch.usage.used,
        ...(patch.usage.size != null ? { contextWindowSize: patch.usage.size } : {}),
        usedPercent: undefined,
      }
    }
  }
  if (replay) return patch
  if (ev.seq != null) patch.lastUsageEvent = ev.seq
  if (ev.usageSeq != null) patch.lastUsageSeq = ev.usageSeq
  patch.metricsRevision = (s.metricsRevision ?? 0) + 1
  const stats = base && addCall(base, ev)
  if (stats) {
    patch.sessionStats = stats
    patch.statsFreshAt = Date.now()
  }
  return patch
}

export type StatsRefresh = (reason?: 'correct' | 'dispose' | 'ensure', scope?: string) => Promise<void>

export function statsReader(set: SetState, get: () => ChatState): StatsRefresh {
  const { transport } = paneOf(get)
  type Read = { key: string; controller: AbortController; promise: Promise<void>; again: boolean }
  let current: Read | undefined
  const refresh: StatsRefresh = async (reason, scope) => {
    if (reason === 'dispose') {
      if (current && current.key === scope) {
        current.controller.abort()
        current = undefined
      }
      return
    }
    const s = get()
    const key = statsScope(s)
    if (reason === 'correct') set({ metricsRevision: (s.metricsRevision ?? 0) + 1, statsReadAt: undefined })
    if (!key || !s.sessionId || !s.cwd || (typeof document !== 'undefined' && document.visibilityState === 'hidden')) return
    if (current?.key === key) {
      if (reason === 'correct') current.again = true
      return current.promise
    }
    if (reason === 'ensure' && s.statsScopeKey === key && s.statsReadAt != null && Date.now() - s.statsReadAt < 1000) return
    current?.controller.abort()
    const read: Read = { key, controller: new AbortController(), promise: Promise.resolve(), again: false }
    current = read
    const valid = () => current === read && statsScope(get()) === key && !read.controller.signal.aborted
    const { sessionId, cwd } = s
    const run = async () => {
      try {
        const stats = await transport.sessionStats(sessionId, cwd, read.controller.signal)
        if (!valid()) return
        if (!read.again) {
          const now = get()
          const newer = now.sessionStats !== s.sessionStats && now.statsScopeKey === key
          if (newer && (stats.usageSeq ?? -1) < (now.sessionStats?.usageSeq ?? 0)) return
          // A delta can arrive during the very first read, before there is
          // a baseline. Correct a crossed boundary once the read settles.
          if (stats.usageSeq != null && (now.lastUsageSeq ?? -1) > stats.usageSeq && now.lastUsageSeq !== s.lastUsageSeq) read.again = true
          const context = now.usage === s.usage ? stats.context : undefined
          const nextSize = context
            ? positiveSize(context.size) ?? positiveSize(now.usage?.size) ?? activeContextWindow(activeModel(now))
            : undefined
          const windowChanged = context && (context.used !== now.usage?.used || nextSize !== now.usage?.size)
          set({
            sessionStats: stats, statsScopeKey: key, statsFreshAt: Date.now(), statsReadAt: Date.now(), statsFailed: false,
            ...(context ? { usage: { used: context.used ?? undefined, size: nextSize } } : {}),
            ...(windowChanged && now.sessionStatus ? {
              sessionStatus: {
                ...now.sessionStatus,
                contextTokens: context.used ?? undefined,
                ...(nextSize != null ? { contextWindowSize: nextSize } : {}),
                usedPercent: undefined,
              },
            } : {}),
          })
        }
      } catch {
        if (valid()) set({ statsFailed: true })
      } finally {
        if (current === read) current = undefined
      }
      if (read.again && statsScope(get()) === key && !read.controller.signal.aborted) await refresh()
    }
    read.promise = run()
    return read.promise
  }
  return refresh
}
