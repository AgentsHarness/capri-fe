import { paneOf } from '../../paneScope'
import { toastFor } from '../../toast'
import { canCycleMode } from '../commandAccess'
import { workspaceScope } from '../workspace'
import { ENABLE_ALWAYS_APPROVE_OPTION_ID, turnOnAlwaysApprove } from '../modeApply'
import { approvedPlanExit } from '../runtimeModes'
import { inAlwaysApprove } from '../modeView'
import { answerPending } from '../reply'
import type { ChatState, SetState } from '../types'

export function replyActions(set: SetState, get: () => ChatState) {
  const { transport } = paneOf(get)
  const { pushToast } = toastFor(get)
  return {
    respondPermission: async (requestId, optionId, cancelled, scope, followupMessage) => {
      const req = get().pending.find(r => r.requestId === requestId)
      if (!req) return
      const ok = await answerPending(set, get, req, target => {
        const result = { outcome: cancelled ? 'cancelled' : 'accepted', optionId, scope, followupMessage }
        return transport.respondClientRequest(target, { result })
      })
      if (ok && optionId === ENABLE_ALWAYS_APPROVE_OPTION_ID && !cancelled && !inAlwaysApprove(get())) {
        if (!canCycleMode(get())) return
        const scope = workspaceScope(get())
        const enabled = await turnOnAlwaysApprove(set, get).catch(() => false)
        if (!enabled && workspaceScope(get()) === scope) pushToast('已允许本次请求，始终允许未确认，请核对当前模式')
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
        set(approvedPlanExit(get()))
      }
      return true
    },

    dismissXai: async (requestId) => {
      await get().respondXai(requestId, { outcome: 'cancelled' })
    },
  } satisfies Partial<ChatState>
}
