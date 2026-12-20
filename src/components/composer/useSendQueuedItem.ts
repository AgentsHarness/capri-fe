import { usePane } from '../../hooks/usePane'
import { cancelBeforeSend, queueAccess, rowActions } from '../../store/chat/queueAccess'
import { turnIsLive } from '../../store/chat/turnStatus'
import type { SendOptions } from '../../store/chat/send'
import { workspaceScope } from '../../store/chat/workspace'
import type { ContentBlock } from '../../api/types'
import { escapeSlash } from '../../commands/registry'

type SendQueuedOptions = {
  sendLocal: (
    text: string,
    blocks: ContentBlock[],
    opts?: SendOptions,
  ) => Promise<unknown>
  pushHistory: (text: string, isShell?: boolean) => void
  setInterjectTarget: (target: { id: string; scope: string; version?: number } | null) => void
}

/**
 * 队列行「立即发送」：agent-owned 行走 interject，降级行 cancel-then-send。
 * 返回 null = 这次点击没有接手；接手则返回派发完成的 promise。
 */
export function useSendQueuedItem({
  sendLocal,
  pushHistory,
  setInterjectTarget,
}: SendQueuedOptions) {
  const { mutateQueue, pushToast, transport, useChatStore, usePromptQueue } = usePane()
  const sendQueuedItem = (id?: string, skipConfirm = false): Promise<void> | null => {
    const st = useChatStore.getState()
    if (st.sessionId && st.historyLoading) {
      pushToast('正在切换会话，请稍候再发送')
      return null
    }
    const q = usePromptQueue.getState()
    if (q.sending) return null

    // Stale-queue guard: the queue is tagged with the session it was
    // queued in. If that session is no longer active (a sessionId change
    // path missed the tracking subscription, or the host switched
    // sessions), NEVER deliver it here — swap to the active session's
    // queue instead (the stray queue stays stashed under its own id).
    const activeSession = useChatStore.getState().sessionId ?? ''
    if (q.sessionId != null && q.sessionId !== activeSession) {
      q.switchSession(activeSession || undefined)
      return null
    }
    const item = id ? q.queue.find((x) => x.id === id) : q.queue[0]
    if (!item || !rowActions(item, queueAccess(st, q.steerAvailable), q.snapshotReady).promote) return null
    const scope = workspaceScope(st)
    const current = () => scope === workspaceScope(useChatStore.getState()) && q.generation === usePromptQueue.getState().generation
    if (!skipConfirm && (st.xaiRequests.length > 0 || st.pending.length > 0)) {
      setInterjectTarget({ id: item.id, scope, version: item.version })
      return null
    }
    q.setSending(true)
    return (async () => {
      try {
        if (!item.degraded) {
          await mutateQueue('立即发送', [item], () => transport.queueInterject(
            { id: item.id, expectedVersion: item.version }, activeSession,
          ))
          return
        }
        const steer = item.retrySteer === true || item.behavior === 'steer'
        if (steer) {
          if (!turnIsLive(st) || !queueAccess(st, q.steerAvailable).steer) {
            pushToast('原回合已不能接收引导，请核对后重新输入')
            return
          }
        } else if (!await cancelBeforeSend(useChatStore.getState) || !current()) return
        if (!usePromptQueue.getState().queue.includes(item)) return
        q.removeAt(item.id, true)
        let submitted = false
        try {
          // The display text may differ from the wire blocks (literal slash,
          // command metadata, images). Preserve the full original payload.
          await sendLocal(item.text, item.blocks, {
            promptId: item.id, questionTimeoutSecs: item.questionTimeoutSecs, steer,
            onLocalEcho: () => { submitted = true },
          })
          if (submitted && current() && useChatStore.getState().conn !== 'error') pushHistory(escapeSlash(item.text))
        } catch (error) {
          if (current()) pushToast('重试失败：' + String(error))
        } finally {
          if (!submitted && current()) q.requeueFront(activeSession, item)
        }
      } finally {
        if (current()) q.setSending(false)
      }
    })()
  }


  return sendQueuedItem
}
