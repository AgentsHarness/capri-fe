import type { PendingReq } from '../../api/types'
import { transport } from '../../api/client'
import { pushToast } from '../toast'
import type { ChatState, SetState } from './types'
import { captureAsyncScope, isAsyncScopeCurrent, runtime } from './globals'
import { viewRuntime } from './runtimes'

// Only this boundary translates the pre-v7 method names. Dedicated views
// still consume their original payloads and native outcome vocabulary.
const legacyKinds = new Map([
  ['session/request_permission', 'permission'], ['x.ai/ask_user_question', 'question'],
  ['x.ai/exit_plan_mode', 'plan'], ['x.ai/diff_review', 'diff_review'],
  ['x.ai/folder_trust/request', 'folder_trust'], ['x.ai/mcp/elicit', 'mcp_elicit'],
])
const cardMethods = new Map(Array.from(legacyKinds, ([method, kind]) => [kind, method]))
const questionKinds = new Set(['question', 'questions', 'permission', 'input', 'editor'])

export function deadlineOf(req: PendingReq): number | undefined {
  const deadline = req.deadlineAt ?? req.params?.deadlineAt
  return typeof deadline === 'number' && Number.isFinite(deadline) && deadline > 0 ? deadline : undefined
}

function normalized(req: PendingReq): PendingReq | undefined {
  const typed = req.interactionKind ?? req.params?.interactionKind
  const kind = typed ?? legacyKinds.get(req.method)
  if (typeof kind !== 'string') return
  const permissionMeta = kind === 'permission' && (req.permissionMeta ?? (!typed && req.method === 'session/request_permission'))
  const method = !permissionMeta && questionKinds.has(kind) ? 'x.ai/ask_user_question' : cardMethods.get(kind)
  if (!method) return
  if (typed && method === 'x.ai/ask_user_question') {
    const questions = req.params?.questions
    if (!Array.isArray(questions) || !questions.length || questions.some(q => !q || typeof q.question !== 'string' ||
      !Array.isArray(q.options) || q.options.some((o: unknown) => !o || typeof (o as {label?: unknown}).label !== 'string'))) return
  }
  if (typed && permissionMeta && (!Array.isArray(req.params?.options) || req.params.options.some(o => !o || typeof o.optionId !== 'string'))) return
  if (req.method === method && req.permissionMeta === permissionMeta && req.deadlineAt === deadlineOf(req)) return req
  return { ...req, method, permissionMeta, deadlineAt: deadlineOf(req) }
}

function requestKey(hostId: string | undefined, sid: string | undefined, id: string) {
  return JSON.stringify([hostId, sid, id])
}

export function resolvedPatch(s: ChatState, id: string, receivedAt?: number, sid = s.sessionId): Partial<ChatState> {
  const key = requestKey(s.hostId, sid, id)
  const matches = (r: PendingReq) => r.requestId === id && (!receivedAt || !r.receivedAt || r.receivedAt === receivedAt)
  const stamp = receivedAt ?? (sid === s.sessionId ? s.pending.find(matches)?.receivedAt ?? s.xaiRequests.find(matches)?.receivedAt : undefined) ?? 0
  const settled = new Map(s.resolvedInteractions)
  settled.set(key, Math.max(stamp, settled.get(key) ?? 0))
  if (settled.size > 512) settled.delete(settled.keys().next().value!)
  if (sid !== s.sessionId) return { resolvedInteractions: settled }
  return { resolvedInteractions: settled, pending: s.pending.filter(r => !matches(r)), xaiRequests: s.xaiRequests.filter(r => !matches(r)) }
}

export function canRespond(s: ChatState): boolean {
  if (!s.sessionId || s.guestIdentity || !s.hostId || s.hostId !== s.runtimeHost ||
    (s.selectedHostId && s.selectedHostId !== s.hostId) || (s.conn !== 'ready' && s.conn !== 'busy')) return false
  const info = s.runtimes?.find(row => row.id === viewRuntime(s))
  if (s.runtimes && !info?.available) return false
  return info?.capabilities.clientResponse ?? ((info?.capabilityVersion ?? 0) < 7)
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
  const seen = new Set<string>()
  if (sessionId && !state?.guestIdentity) {
    for (const req of reqs ?? []) {
      if (!req?.requestId || req.sessionId !== sessionId || seen.has(req.requestId)) continue
      const closed = state?.resolvedInteractions?.get(requestKey(hostId, sessionId, req.requestId))
      if (closed != null && (!closed || !req.receivedAt || req.receivedAt <= closed)) continue
      if ((deadlineOf(req) ?? Infinity) <= Date.now()) continue
      seen.add(req.requestId)
      const row = normalized(req)
      if (!row) unsupported.push(req)
      else if (row.permissionMeta) pending.push(row)
      else xaiRequests.push(row)
    }
  }
  return { pending, xaiRequests, unsupported }
}

export function pendingSnapshot(s: ChatState, reqs: PendingReq[] | undefined, sid = s.sessionId, hostId = s.hostId) {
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
): Promise<boolean> {
  const current = interactionScope(get)
  const merge = beginPendingRead(get)
  try {
    const st = await transport.status()
    if (!current() || myGen !== runtime.sessionSwitchGen || get().sessionId !== sessionId || st.hostId && st.hostId !== get().hostId) return false
    const cards = merge(st.pendingRequests)
    if (!cards) return false
    set(cards)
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
      set(pendingSnapshot(state, [...state.pending, ...state.xaiRequests]))
    }, Math.min(2147483647, Math.max(0, deadline - Date.now())))
  }
  schedule(get())
  const stop = subscribe((s, prev) => {
    if (s.pending !== prev.pending || s.xaiRequests !== prev.xaiRequests) schedule(s)
  })
  return () => { stop(); clearTimeout(timer) }
}
