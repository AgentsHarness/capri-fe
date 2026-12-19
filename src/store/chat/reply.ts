import { paneService } from '../paneScope'
import type { PendingReq } from '../../api/types'
import { sameInteraction, validIdentity } from '../../api/interaction'
import { AgentTurnError } from '../../api/transport'
import { toastFor } from '../toast'
import { globalsFor } from './globals'
import { canRespond, deadlineOf, interactionScope, notifyExpired, resolvedPatch, syncPendingForSession } from './pending'
import type { ChatState, SetState } from './types'

const repliesFor = paneService(() => ({ submitting: new Set<string>(), uncertain: new Set<string>() }))

export async function answerPending(
  set: SetState, get: () => ChatState, req: PendingReq,
  send: (target: Pick<PendingReq, 'requestId' | 'sessionId' | 'receivedAt' | 'interactionKind'>) => Promise<void>, silent = false,
): Promise<boolean> {
  const { pushToast } = toastFor(get)
  const { runtime } = globalsFor(get)
  const { submitting, uncertain } = repliesFor(get)
  const state = get()
  const sid = state.sessionId
  if (!sid || !canRespond(state) || req.sessionId !== sid) return false
  const current = interactionScope(get)
  if (!validIdentity(req)) {
    if (!silent) pushToast('交互请求缺少有效身份，请刷新会话')
    return false
  }
  const target = { requestId: req.requestId, sessionId: sid, receivedAt: req.receivedAt, interactionKind: req.interactionKind }
  const key = JSON.stringify([state.hostId, sid, req.requestId, req.receivedAt, req.interactionKind])
  if (submitting.has(key)) return false
  const clear = () => {
    uncertain.delete(key)
    set(resolvedPatch(get(), req))
  }
  const reconcile = async () => {
    if (!await syncPendingForSession(sid, get, set, runtime.sessionSwitchGen) || !current()) return false
    uncertain.delete(key)
    return [...get().pending, ...get().xaiRequests].some(r => sameInteraction(r, req))
  }
  submitting.add(key)
  try {
    if (uncertain.has(key) && !await reconcile()) {
      if (current() && uncertain.has(key)) pushToast('暂时无法核对应答状态，请稍后重试')
      return false
    }
    if (!current() || !canRespond(get())) return false
    if ((deadlineOf(req) ?? Infinity) <= Date.now()) {
      if (!silent) notifyExpired(req, get)
      clear()
      return false
    }
    await send(target)
    if (!current()) return false
    clear()
    return true
  } catch (error) {
    if (!current()) return false
    const message = error instanceof Error ? error.message : String(error)
    if (error instanceof AgentTurnError ? error.status === 404 : /不存在|已过期|已处理或过期|not found|expired/i.test(message)) {
      clear()
      return false
    }
    if (!(error instanceof AgentTurnError) || error.delivery === 'unknown') {
      uncertain.add(key)
      await reconcile()
    }
    if (current() && !silent) pushToast(`回执发送失败: ${message}`)
    return false
  } finally {
    submitting.delete(key)
  }
}
