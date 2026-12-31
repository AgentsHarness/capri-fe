import type { StoreApi } from 'zustand'
import { paneOf } from '../paneScope'
import { queueFor } from '../promptQueue'
import { checkDeliveries } from './checkDeliveries'
import { captureAsyncScope, isAsyncScopeCurrent } from './globals'
import { historyDetailParam } from './historyFill'
import { beginPendingRead } from './pending'
import { restoreRuntimeMode } from './runtimeModes'
import { hostDisconnected, needsHostHandshake, viewRuntime } from './runtimes'
import { markSessionInUse } from './workspace'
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
  if (state.recovery && (!status.ready || status.bootError)) return false
  let row = status.roster?.find(item => item.sessionId === sessionId)
  const runtimeId = state.recovery?.runtimeId || viewRuntime(state)
  let resumed: Awaited<ReturnType<typeof transport.sessionResume>> | undefined
  if (state.recovery && state.recovery.reattach !== false && sessionId && cwd && !row && status.sessionId !== sessionId) {
    if (!state.recovery.reattach) set({ recovery: { ...state.recovery, reattach: true } })
    if (!runtimeId || !status.runtimes?.some(item => item.available && item.id === runtimeId)) return false
    try {
      resumed = await transport.sessionResume({ sessionId, cwd })
      if (!current() || resumed.runtimeId !== runtimeId) return false
    } catch (error) {
      if (current() && markSessionInUse(get(), set, error)) return true
      throw error
    }
    merge = beginPendingRead(get)
    status = await transport.status()
    if (!current() || status.hostId !== state.hostId || !status.ready || status.bootError) return false
    row = status.roster?.find(item => item.sessionId === sessionId)
  }
  if (row && ((runtimeId && row.runtimeId !== runtimeId) || (cwd && row.cwd && row.cwd !== cwd))) return false
  // 名册只列驻留会话。空闲会话 resume 成功后要等下一次发送才会启动进程。
  if (get().recovery?.reattach && (row || resumed)) {
    set({ recovery: { ...get().recovery, reattach: false } })
    restoreRuntimeMode(get, set, row?.runtimeMode ?? resumed?.modes)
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
    // A prefetched page can finish replay synchronously, so React may never
    // observe historyLoading and trigger the usual post-load stats read.
    void get().refreshSessionStats('ensure')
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
        const state = get()
        if (state.mode === 'hub' && needsHostHandshake(state) && state.layerErrors.hub?.id !== 'hub-ws') {
          await state.refreshHosts()
        }
        if (ticket !== generation) return
        if (await recoverSession(get, set, () => ticket === generation)) {
          if (ticket !== generation) return
          failures = 0
          set({ recovery: undefined })
          return
        }
      } catch {
        if (ticket === generation && !get().recovery) set({ recovery: {} })
      }
      if (ticket === generation) schedule(Math.min(8000, 1000 * 2 ** failures++))
    }, delay)
  }
  const unsubscribe = api.subscribe((state, previous) => {
    const hostChanged = state.hostId !== previous.hostId || state.guestIdentity !== previous.guestIdentity
    const sessionChanged = state.sessionId !== previous.sessionId
    if (hostChanged || sessionChanged) {
      cancel()
      if (state.recovery) set({ recovery: undefined })
      if (hostChanged) return
    }
    if (!state.hostId || state.guestIdentity || state.hostUpgradeRequired) return
    if (state.runtimeHost === state.hostId && !state.historyLoading) {
      if (!previous.runtimeHost && state.recovery) schedule(100)
    } else if (!state.runtimeHost && (previous.runtimeHost || sessionChanged || state.conn === 'error' || state.layerErrors.hub)) {
      if (get().recovery && !previous.runtimeHost) return
      const target = sessionChanged ? get() : previous
      set({ recovery: { runtimeId: target.sessionId ? viewRuntime(target) : undefined } })
      schedule(1000)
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
