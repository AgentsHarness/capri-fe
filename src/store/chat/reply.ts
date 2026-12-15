import type { PendingReq } from '../../api/types'
import { interactionKind } from '../../api/interaction'
import { AgentTurnError } from '../../api/transport'
import { pushToast } from '../toast'
import { runtime } from './globals'
import { canRespond, deadlineOf, interactionScope, resolvedPatch, syncPendingForSession, unifiedResponse } from './pending'
import type { ChatState, SetState } from './types'

const submitting = new Set<string>()
const uncertain = new Set<string>()

export async function answerPending(
  set: SetState, get: () => ChatState, req: PendingReq,
  send: (target: Pick<PendingReq, 'sessionId' | 'receivedAt' | 'interactionKind'>) => Promise<void>, silent = false,
): Promise<boolean> {
  const state = get()
  const sid = state.sessionId
  if (!sid || !canRespond(state) || req.sessionId && req.sessionId !== sid) return false
  const current = interactionScope(get)
  const standard = unifiedResponse(state)
  const kind = interactionKind(req)
  if (standard && (!kind || !req.sessionId || !Number.isSafeInteger(req.receivedAt) || (req.receivedAt ?? 0) <= 0)) {
    if (!silent) pushToast('交互请求缺少有效身份，请刷新会话')
    return false
  }
  const target = { sessionId: sid, receivedAt: req.receivedAt, ...(standard ? { interactionKind: kind } : {}) }
  const key = JSON.stringify([state.hostId, sid, req.requestId, req.receivedAt])
  if (submitting.has(key)) return false
  const clear = () => {
    uncertain.delete(key)
    set(resolvedPatch(get(), req.requestId, req.receivedAt))
  }
  const reconcile = async () => {
    if (!await syncPendingForSession(sid, get, set, runtime.sessionSwitchGen) || !current()) return false
    uncertain.delete(key)
    return [...get().pending, ...get().xaiRequests].some(r => r.requestId === req.requestId && r.receivedAt === req.receivedAt)
  }
  submitting.add(key)
  try {
    if (uncertain.has(key) && !await reconcile()) {
      if (current() && uncertain.has(key)) pushToast('暂时无法核对应答状态，请稍后重试')
      return false
    }
    if (!current() || !canRespond(get()) || unifiedResponse(get()) !== standard) return false
    if ((deadlineOf(req) ?? Infinity) <= Date.now()) {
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
