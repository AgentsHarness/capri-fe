import type { StoreApi } from 'zustand'
import { paneOf } from '../paneScope'
import { queueFor } from '../promptQueue'
import { checkDeliveries } from './checkDeliveries'
import { captureAsyncScope, isAsyncScopeCurrent } from './globals'
import { historyDetailParam } from './historyFill'
import { beginPendingRead } from './pending'
import { restoreRuntimeMode } from './runtimeModes'
import { hostDisconnected, viewRuntime } from './runtimes'
import type { ChatState, SetState } from './types'

export async function recoverSession(get: () => ChatState, set: SetState, active = () => true) {
  const { transport } = paneOf(get)
  const state = get()
  const { sessionId, cwd, workspaceEpoch, entries, historyLoadedStart } = state
  const offline = (live: ChatState) => hostDisconnected(live.recovery?.reattach ? { ...live, recovery: undefined } : live)
  if (state.guestIdentity || offline(state) || state.historyLoading || state.historyLoadingMore ||
      state.newSessionPending || state.hostUpgradeRequired) return false
  const scope = captureAsyncScope(get, sessionId, cwd)
  const current = () => active() && isAsyncScopeCurrent(get, scope) && get().workspaceEpoch === workspaceEpoch &&
    !offline(get()) && !get().guestIdentity && viewRuntime(get()) === viewRuntime(state)
  let merge = beginPendingRead(get)
  let status = await transport.status()
  if (!current() || status.hostId !== state.hostId) return false
  let row = status.roster?.find(item => item.sessionId === sessionId)
  const runtimeId = state.recovery?.runtimeId ?? viewRuntime(state)
  if (state.recovery && sessionId && cwd && !row && status.sessionId !== sessionId && status.ready) {
    if (!state.recovery.reattach) set({ recovery: { ...state.recovery, reattach: true } })
    if (!runtimeId || !status.runtimes?.some(item => item.available && item.id === runtimeId)) return false
    const loaded = await transport.sessionResume({ sessionId, cwd })
    if (!current() || loaded.runtimeId !== runtimeId) return false
    merge = beginPendingRead(get)
    status = await transport.status()
    if (!current() || status.hostId !== state.hostId) return false
    row = status.roster?.find(item => item.sessionId === sessionId)
    if (!row) return false
  }
  if (row && ((runtimeId && row.runtimeId !== runtimeId) || (cwd && row.cwd && row.cwd !== cwd))) return false
  if (get().recovery?.reattach && row) {
    set({ recovery: { ...get().recovery, reattach: false } })
    restoreRuntimeMode(get, set, row.runtimeMode)
    void get().refreshGitInfo()
  }
  const pending = merge(status.pendingRequests)
  if (pending) set(pending)
  void get().refreshSessionLists(0)
  if (!sessionId || !cwd) return true
  void get().refreshRunningTasks(sessionId, cwd)
  const { reconcileQueue } = queueFor(get)
  const queueRead = reconcileQueue()
  const page = await transport.loadSessionHistory(sessionId, cwd, {
    ...(historyLoadedStart == null ? { turnIndex: 1 } : { offset: historyLoadedStart }),
    detail: historyDetailParam(),
  })
  const queueOK = await queueRead
  if (!current() || get().historyLoading || get().historyLoadingMore || get().entries !== entries ||
      get().currentPromptId !== state.currentPromptId || get().liveStream !== state.liveStream) return false
  const completePage = page.updates?.length && (page.totalCount ?? Infinity) >= (state.historyTotalCount ?? 0)
  const outstanding = entries.some(entry => entry.kind === 'user' && entry.delivery === 'sending')
  if (completePage && !outstanding) {
    await get().loadHistory(sessionId, cwd, { page, recoverFrom: historyLoadedStart ?? page.promptStarts?.at(-1) ?? 0 })
    if (!current() || get().historyLoadError) return false
  }
  if (row?.busy && !get().turnStartedAt && !get().historyLoading) {
    set({ conn: 'busy', phaseText: 'Agent 执行中', turnStartedAt: state.turnStartedAt ?? row.lastActiveAt ?? Date.now() })
  }
  await checkDeliveries(get, set)
  return current() && !outstanding && queueOK !== false
}

export function watchRecovery(get: () => ChatState, set: SetState, api: StoreApi<ChatState>) {
  const { transport } = paneOf(get)
  let timer: ReturnType<typeof setTimeout> | undefined
  let generation = 0
  let failures = 0
  let suspended = false
  let confirmed: number | undefined
  let progress: string | undefined
  function cancel() {
    generation++
    failures = 0
    clearTimeout(timer)
    timer = undefined
  }
  function schedule(delay: number) {
    clearTimeout(timer)
    const ticket = ++generation
    timer = setTimeout(async () => {
      timer = undefined
      if (document.hidden || !navigator.onLine || get().guestIdentity || get().hostUpgradeRequired) return
      try {
        if (get().mode === 'hub' && !get().runtimeHost && get().layerErrors.hub?.id !== 'hub-ws') {
          await get().refreshHosts()
        }
        if (ticket !== generation) return
        if (await recoverSession(get, set, () => ticket === generation)) {
          if (ticket !== generation) return
          failures = 0
          confirmed = Date.now()
          set({ recovery: undefined })
          return
        }
      } catch {
        if (ticket === generation && !get().recovery) set({ recovery: { at: confirmed, progress } })
      }
      if (ticket === generation) schedule(Math.min(8000, 1000 * 2 ** failures++))
    }, delay)
  }
  const unsubscribe = api.subscribe((state, previous) => {
    if (state.hostId !== previous.hostId || state.sessionId !== previous.sessionId || state.guestIdentity !== previous.guestIdentity) {
      cancel()
      confirmed = undefined
      progress = undefined
      if (state.recovery) set({ recovery: undefined })
    }
    if (!state.hostId || state.guestIdentity || state.hostUpgradeRequired) return
    if (state.runtimeHost === state.hostId && !state.historyLoading) {
      if (previous.historyLoading || previous.runtimeHost !== state.runtimeHost || state.entries !== previous.entries ||
          state.pending !== previous.pending || state.xaiRequests !== previous.xaiRequests || state.conn !== previous.conn) {
        confirmed = Date.now()
        progress = state.pending.length || state.xaiRequests.length ? '等待处理'
          : state.conn === 'busy' || state.turnStartedAt ? state.phaseText || '执行中' : '就绪'
      }
      if (!previous.runtimeHost && state.recovery) schedule(100)
    } else if (!state.runtimeHost && (previous.runtimeHost || state.conn === 'error' || state.layerErrors.hub)) {
      if (!state.recovery) {
        const last = previous.runtimeHost === state.hostId ? transport.lastLiveEventAt() : null
        set({ recovery: { at: confirmed ?? last ?? undefined, progress: progress ?? previous.phaseText,
          runtimeId: previous.sessionId ? viewRuntime(previous) : undefined } })
        schedule(1000)
      }
    }
  })
  const offline = () => {
    suspended = true
    if (get().mode === 'hub') transport.emitLocal({ type: 'hub_conn', online: false })
    else transport.emitLocal({ type: 'local_sse_disconnected' })
  }
  const resume = () => {
    if (document.hidden || !navigator.onLine) return
    if (suspended) {
      suspended = false
      transport.connect()
    }
    if (get().guestIdentity) void get().refreshGuestStatus()
    else if (get().hostId) schedule(150)
  }
  const restorePage = (event: PageTransitionEvent) => {
    if (event.persisted) resume()
  }
  window.addEventListener('offline', offline)
  window.addEventListener('online', resume)
  window.addEventListener('pageshow', restorePage)
  document.addEventListener('visibilitychange', resume)
  function stop() {
    cancel()
    unsubscribe()
    window.removeEventListener('offline', offline)
    window.removeEventListener('online', resume)
    window.removeEventListener('pageshow', restorePage)
    document.removeEventListener('visibilitychange', resume)
  }
  return { stop, request: () => schedule(100) }
}
