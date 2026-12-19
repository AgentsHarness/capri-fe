import { paneService } from '../../store/paneScope'
import { usePane } from '../../hooks/usePane'
import { useCallback, useEffect, useRef } from 'react'
import { workspaceScope } from '../../store/chat/workspace'
import { sessionCapability } from '../../store/chat/runtimes'
import { reportAllowed } from '../../store/chat/metrics'

export function useMetricScope(capability?: 'contextUsage' | 'sessionInfo' | 'sessionUsage') {
  const { useChatStore } = usePane()
  return useChatStore(s => {
    if (!reportAllowed(s) || (capability && !sessionCapability(s, capability))) return
    return workspaceScope(s)
  })
}

// Context and session summary can request the same details during a tab
// switch. Keep only pending calls across tabs, never a completed snapshot.
const detailsFor = paneService(() => new Map<string, Promise<unknown>>())
export function useSessionDetails() {
  const { paneScope, transport, useChatStore } = usePane()
  const pendingDetails = detailsFor(paneScope)
  const owned = useRef(new Set<string>())
  useEffect(() => {
    const keys = owned.current
    return () => {
      for (const key of keys) pendingDetails.delete(key)
      keys.clear()
    }
  }, [pendingDetails])
  return useCallback((sessionId: string) => {
    const state = useChatStore.getState()
    const key = JSON.stringify([workspaceScope(state), sessionId, state.metricsRevision, state.runtimeModelRevision])
    const pending = pendingDetails.get(key)
    if (pending) return pending
    const request = transport.sessionInfoExt({ sessionId }).finally(() => {
      if (pendingDetails.get(key) === request) {
        pendingDetails.delete(key)
        owned.current.delete(key)
      }
    })
    owned.current.add(key)
    pendingDetails.set(key, request)
    return request
  }, [transport, pendingDetails, useChatStore])
}

// Overlay components stay mounted. Share pending requests across quick
// reopens and retain only the latest successful snapshot for five seconds.
export function useMetricRead<T>() {
  const { useChatStore } = usePane()
  const generation = useRef(0)
  const pending = useRef(new Map<string, Promise<T>>())
  const last = useRef<{ key: string; data: T; at: number } | undefined>(undefined)
  return useCallback(async (query: string, load: () => Promise<T>, force = false) => {
    const s = useChatStore.getState()
    const scope = workspaceScope(s)
    const seq = ++generation.current
    const key = JSON.stringify([scope, s.metricsRevision, s.runtimeModelRevision, s.turnStartedAt, query])
    const cached = last.current
    if (!force && cached?.key === key && Date.now() - cached.at < 5000) return cached.data
    last.current = undefined
    let request = pending.current.get(key)
    if (!request) {
      request = load().finally(() => pending.current.delete(key))
      pending.current.set(key, request)
    }
    const data = await request
    if (generation.current === seq && workspaceScope(useChatStore.getState()) === scope) last.current = { key, data, at: Date.now() }
    return data
  }, [useChatStore])
}
