import { paneService } from '../paneScope'
import { feature } from './extensions'
import { queueCapabilities } from './runtimes'
import { turnIsLive } from './turnStatus'
import { sessionInUse, workspaceScope } from './workspace'
import { usePins } from '../historyPins'
import { toastFor } from '../toast'
import type { ChatState } from './types'
import type { QueuedPrompt } from '../promptQueue'

export function queueAccess(s: ChatState, steerAvailable = true, preferSteer = usePins.getState().fePrefs.steerFollowUps) {
  const caps = queueCapabilities(s)
  const ready = caps.status === 'ready' && !s.guestIdentity && !sessionInUse(s) && (s.conn === 'busy' || s.conn === 'ready')
  const writable = ready && !!s.sessionId && !s.historyLoading && !s.newSessionPending && !s.compaction && !s.modelWriting
  const steer = caps.steer && steerAvailable
  const preference = preferSteer ? 'steer' : 'queue'
  const useSteer = steer && (!caps.followUp || preference === 'steer')
  return {
    ...caps, writable, steer, preference, useSteer,
    read: ready && !!s.sessionId && (caps.followUp || caps.steer || caps.interject),
    enqueue: writable && (caps.followUp || steer),
    toggle: ready && !s.historyLoading && !s.newSessionPending && caps.toggle && (caps.nativePreference ? !!feature(s, 'updateSettings') : steer),
    promote: caps.promote && (!caps.hosted || !turnIsLive(s) || steer),
  }
}

export type QueueAccess = ReturnType<typeof queueAccess>

export function rowActions(row: QueuedPrompt, access: QueueAccess, snapshotReady: boolean) {
  const local = row.degraded === true
  const writable = access.writable && !row.optimistic && !row.uncertain && !row.pending &&
    (local || (snapshotReady && row.behavior !== 'steer' && !row.submitted))
  const texts = row.blocks.filter(b => b.type === 'text')
  const editable = row.editable !== false && texts.length <= 1 && row.blocks.every(b => b.type === 'text' || b.type === 'image') &&
    !texts.some(b => (b as { _meta?: Record<string, unknown> })._meta?.bash_command != null)
  return {
    edit: writable && editable && (local || access.edit),
    remove: writable && (local || access.remove),
    promote: writable && (local || access.promote),
    reorder: writable && !local && access.reorder,
    lock: writable && !local && !row.behavior && !access.hosted && access.lock,
  }
}

// A cancellation receipt only confirms the request. Do not enqueue the new
// input by accident if the terminal event is late or a different turn won.
const cancellingFor = paneService(() => new Set<string>())
export async function cancelBeforeSend(get: () => ChatState) {
  const { pushToast } = toastFor(get)
  const cancelling = cancellingFor(get)
  const state = get()
  if (!turnIsLive(state)) return true
  const scope = workspaceScope(state)
  if (!queueAccess(state).writable || cancelling.has(scope)) return false
  cancelling.add(scope)
  try {
    await state.cancel()
    for (let i = 0; i < 100; i++) {
      const current = get()
      if (scope !== workspaceScope(current) || !queueAccess(current).writable) return false
      if (!turnIsLive(current)) return true
      if (current.currentPromptId !== state.currentPromptId) break
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    pushToast('尚未确认原回合已停止，请核对会话后再发送')
  } catch (e) {
    if (scope === workspaceScope(get())) pushToast(`取消未确认，请核对会话。${String(e)}`)
  } finally {
    cancelling.delete(scope)
  }
  return false
}

export const queueViewFor = paneService(() => {
  // Registered by the chat store to avoid importing it from its own queue.
  let view: () => ChatState = () => ({} as ChatState)
  function registerQueueView(get: () => ChatState) { view = get }
  function queueView() { return view() }

  return { registerQueueView, queueView }
})

export const { registerQueueView, queueView } = queueViewFor()
