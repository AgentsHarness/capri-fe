import { paneOf } from '../paneScope'
import type { PaneOwner } from '../paneScope'
import type { HostStatus, PendingReq } from '../../api/types'
import { questionCard, validIdentity } from '../../api/interaction'
import { toastFor } from '../toast'
import type { ChatState, SetState } from './types'
import { globalsFor, captureAsyncScope, isAsyncScopeCurrent } from './globals'
import { currentRuntime, viewRuntime } from './runtimes'
import { sessionInUse } from './workspace'

const specialized = new Set(['plan', 'diff_review', 'folder_trust', 'mcp_elicit'])

export function deadlineOf(req: PendingReq): number | undefined {
  const deadline = req.deadlineAt
  return typeof deadline === 'number' && Number.isFinite(deadline) && deadline > 0 ? deadline : undefined
}

export function notifyExpired(req: PendingReq, owner?: PaneOwner) {
  const { pushToast } = toastFor(owner)
  const names: Record<string, string> = {
    permission: '操作审批', plan: '计划审批', diff_review: '改动审阅', folder_trust: '目录信任请求', mcp_elicit: 'MCP 请求',
  }
  pushToast(`${names[req.interactionKind] ?? '提问'}已超时`, { type: 'warning' })
}

function validCard(req: PendingReq) {
  if (!validIdentity(req)) return false
  if (req.permissionMeta) {
    const options = req.params?.options
    return req.interactionKind === 'permission' && Array.isArray(options) && options.every(o => typeof o?.optionId === 'string')
  }
  if (!questionCard(req)) return specialized.has(req.interactionKind)
  const questions = req.params?.questions
  const needsID = req.interactionKind === 'select' || req.interactionKind === 'permission'
  return Array.isArray(questions) && questions.length > 0 && questions.every(q => typeof q?.question === 'string' &&
    Array.isArray(q.options) && q.options.every((o: { id?: string; label?: string }) => typeof o?.label === 'string' &&
      (!needsID || typeof o.id === 'string' && o.id !== '')))
}

function requestKey(hostId: string | undefined, req: PendingReq) {
  return JSON.stringify([hostId, req.sessionId, req.requestId, req.interactionKind])
}

export function resolvedPatch(s: ChatState, req: PendingReq): Partial<ChatState> {
  const key = requestKey(s.hostId, req)
  const matches = (r: PendingReq) => r.requestId === req.requestId && r.receivedAt === req.receivedAt && r.interactionKind === req.interactionKind
  const settled = new Map(s.resolvedInteractions)
  settled.set(key, Math.max(req.receivedAt, settled.get(key) ?? 0))
  if (settled.size > 512) settled.delete(settled.keys().next().value!)
  if (req.sessionId !== s.sessionId) return { resolvedInteractions: settled }
  return { resolvedInteractions: settled, pending: s.pending.filter(r => !matches(r)), xaiRequests: s.xaiRequests.filter(r => !matches(r)) }
}

export function hasPendingInteraction(s: ChatState): boolean {
  return !!(s.pending?.length || s.xaiRequests?.length)
}

export function canRespond(s: ChatState): boolean {
  return !!s.sessionId && !s.guestIdentity && !sessionInUse(s) && (s.conn === 'ready' || s.conn === 'busy') &&
    currentRuntime(s)?.capabilities.clientResponse === true
}

export function partitionPendingRequests(
  reqs: PendingReq[] | undefined,
  sessionId: string | undefined,
  state?: ChatState,
  hostId = state?.hostId,
) {
  const pending: PendingReq[] = []
  const xaiRequests: PendingReq[] = []
  const unsupported: PendingReq[] = []
  const latest = new Map<string, PendingReq>()
  if (sessionId && !state?.guestIdentity) {
    for (const req of reqs ?? []) {
      if (!req?.requestId || req.sessionId !== sessionId) continue
      const closed = state?.resolvedInteractions?.get(requestKey(hostId, req))
      if (closed != null && req.receivedAt <= closed) continue
      const prior = latest.get(req.requestId)
      if (!prior || req.receivedAt > prior.receivedAt) latest.set(req.requestId, req)
    }
    for (const req of latest.values()) {
      if ((deadlineOf(req) ?? Infinity) <= Date.now()) continue
      if (!validCard(req)) unsupported.push(req)
      else if (req.permissionMeta) pending.push(req)
      else xaiRequests.push(req)
    }
  }
  return { pending, xaiRequests, unsupported }
}

export function pendingSnapshot(s: ChatState, reqs: PendingReq[] | undefined, sid = s.sessionId, hostId = s.hostId) {
  const { pushToast } = toastFor(s)
  const { pending, xaiRequests, unsupported } = partitionPendingRequests(reqs, sid, s, hostId)
  if (unsupported.length) pushToast('收到当前版本无法显示的交互请求，请检查运行时版本')
  return { pending, xaiRequests }
}

export function interactionScope(get: () => ChatState) {
  const s = get()
  const scope = captureAsyncScope(get, s.sessionId, s.cwd)
  const epoch = s.workspaceEpoch
  const runtimeId = viewRuntime(s)
  return () => isAsyncScopeCurrent(get, scope) && get().workspaceEpoch === epoch &&
    !get().guestIdentity && viewRuntime(get()) === runtimeId
}

// Keep live rows that arrived while status was in flight. Only the latest
// read for this store may replace the snapshot.
const latestRead = new WeakMap<() => ChatState, object>()
export function beginPendingRead(get: () => ChatState) {
  const before = new Set([...get().pending, ...get().xaiRequests])
  latestRead.set(get, before)
  return (rows: PendingReq[] | undefined) => {
    if (latestRead.get(get) !== before) return
    const live = [...get().pending, ...get().xaiRequests].filter(r => !before.has(r))
    return pendingSnapshot(get(), [...live, ...rows ?? []])
  }
}

export async function syncPendingForSession(
  sessionId: string, get: () => ChatState, set: SetState, myGen: number,
  onStatus?: (status: HostStatus) => void,
): Promise<boolean> {
  const { transport } = paneOf(get)
  const { runtime } = globalsFor(get)
  const current = interactionScope(get)
  const merge = beginPendingRead(get)
  try {
    const st = await transport.status()
    if (!current() || myGen !== runtime.sessionSwitchGen || get().sessionId !== sessionId || st.hostId && st.hostId !== get().hostId) return false
    const cards = merge(st.pendingRequests)
    if (!cards) return false
    set(cards)
    onStatus?.(st)
    return true
  } catch {
    return false
  }
}

export function watchPending(get: () => ChatState, set: SetState, subscribe: (fn: (s: ChatState, prev: ChatState) => void) => () => void) {
  let timer: ReturnType<typeof setTimeout> | undefined
  function schedule(s: ChatState) {
    clearTimeout(timer)
    const cards = [...s.pending ?? [], ...s.xaiRequests ?? []]
    const deadline = Math.min(...cards.map(r => deadlineOf(r) ?? Infinity))
    if (!Number.isFinite(deadline)) return
    timer = setTimeout(() => {
      const state = get()
      const requests = [...state.pending, ...state.xaiRequests]
      const now = Date.now()
      for (const req of requests) {
        if ((deadlineOf(req) ?? Infinity) <= now) notifyExpired(req, get)
      }
      set(pendingSnapshot(state, requests))
    }, Math.min(2147483647, Math.max(0, deadline - Date.now())))
  }
  schedule(get())
  const stop = subscribe((s, prev) => {
    if (s.pending !== prev.pending || s.xaiRequests !== prev.xaiRequests) schedule(s)
  })
  return () => { stop(); clearTimeout(timer) }
}
