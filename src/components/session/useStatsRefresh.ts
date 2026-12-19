import { usePane } from '../../hooks/usePane'
import { useEffect, useRef, useState } from 'react'
import { statsScope } from '../../store/chat/metrics'
import { turnIsLive } from '../../store/chat/turnStatus'

// Three old polling periods tolerate bursty streams. Durations and tool
// counts without a live equivalent are reconciled on the terminal event.
const STALE_MS = 15_000

export function useStatsRefresh() {
  const { useChatStore } = usePane()
  const scope = useChatStore(statsScope)
  const loading = useChatStore(s => s.historyLoading)
  const live = useChatStore(turnIsLive)
  const failed = useChatStore(s => s.statsFailed)
  const fresh = useChatStore(s => s.statsFreshAt)
  const refresh = useChatStore(s => s.refreshSessionStats)
  const liveSince = useRef(0)
  useEffect(() => { liveSince.current = Date.now() }, [live, scope])
  const [visible, setVisible] = useState(() => document.visibilityState !== 'hidden')
  useEffect(() => {
    const update = () => setVisible(document.visibilityState !== 'hidden')
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [])
  useEffect(() => {
    if (!scope || !visible) return
    return () => { void refresh('dispose', scope) }
  }, [scope, visible, refresh])
  useEffect(() => {
    if (!scope || !visible || loading) return
    void refresh('ensure')
  }, [scope, visible, loading, refresh])
  useEffect(() => {
    if (!scope || !visible || loading || (!live && !failed)) return
    let stopped = false
    let timer: number
    const tick = async () => {
      await refresh()
      if (!stopped && live) timer = window.setTimeout(tick, STALE_MS)
    }
    // Idle failures get one retry. An unchanged idle view never polls.
    const age = fresh == null || failed ? 0 : Math.max(0, Date.now() - Math.max(fresh, liveSince.current))
    timer = window.setTimeout(tick, Math.max(0, STALE_MS - age))
    return () => { stopped = true; window.clearTimeout(timer) }
  }, [scope, visible, loading, live, failed, fresh, refresh])
}
