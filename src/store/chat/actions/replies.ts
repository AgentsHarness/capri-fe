import { paneOf } from '../../paneScope'
import { toastFor } from '../../toast'
import { modeControl } from '../commandAccess'
import { currentExtension } from '../extensions'
import { ENABLE_ALWAYS_APPROVE_OPTION_ID, turnOnAlwaysApprove } from '../modeApply'
import { modesFor } from '../modePersist'
import { inAlwaysApprove, isPlanPermissionSignal } from '../modeView'
import { answerPending } from '../reply'
import type { ChatState, SetState } from '../types'

export function replyActions(set: SetState, get: () => ChatState) {
  const { transport } = paneOf(get)
  const { pushToast } = toastFor(get)
  const { markPlanExitApproved } = modesFor(get)
  return {
    respondPermission: async (requestId, optionId, cancelled, scope, followupMessage) => {
      const req = get().pending.find(r => r.requestId === requestId)
      if (!req) return
      const ok = await answerPending(set, get, req, target => {
        const result = { outcome: cancelled ? 'cancelled' : 'accepted', optionId, scope, followupMessage }
        return transport.respondClientRequest(target, { result })
      })
      if (ok && optionId === ENABLE_ALWAYS_APPROVE_OPTION_ID && !cancelled && !inAlwaysApprove(get())) {
        const modes = modeControl(get())
        if (!modes) return
        const current = currentExtension(get, modes.key)
        const enabled = await turnOnAlwaysApprove(set, get).catch(() => false)
        if (!enabled && current()) pushToast('已允许本次请求，始终允许未确认，请核对当前模式')
      }
    },

    respondXai: async (requestId: string, result?: Record<string, unknown>, error?: string) => {
      const req = get().xaiRequests.find((r) => r.requestId === requestId)
      const answer = error ? { error } : result ? { result } : undefined
      if (!req || !answer) return false
      const ok = await answerPending(set, get, req, target =>
        transport.respondClientRequest(target, answer), !!error)
      if (!ok) return false
      // A confirmed plan exit clears the local flag even when the driver
      // does not emit a separate mode update.
      if (
        !error &&
        req.interactionKind === 'plan' &&
        (result as { outcome?: string } | undefined)?.outcome !== 'cancelled'
      ) {
        const s = get()
        set({
          planMode: false,
          ...(isPlanPermissionSignal(s.permissionMode) ? { permissionMode: undefined } : {}),
        })
        // Arm the grace window: a 'plan' broadcast queued before the
        // approval can still land after it (SSE and this HTTP response are
        // separate channels) — planOnWithinGrace() suppresses it, so the
        // flag we just cleared cannot be resurrected by a stale event.
        markPlanExitApproved()
      }
      return true
    },

    dismissXai: async (requestId) => {
      await get().respondXai(requestId, { outcome: 'cancelled' })
    },
  } satisfies Partial<ChatState>
}
