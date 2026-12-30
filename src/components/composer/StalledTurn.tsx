import { TriangleAlert } from 'lucide-react'
import { useState } from 'react'
import { usePane } from '../../hooks/usePane'
import { hostDisconnected } from '../../store/chat/runtimes'
import { workspaceScope } from '../../store/chat/workspace'

export function StalledTurn() {
  const { useChatStore, transport, pushToast } = usePane()
  const sessionId = useChatStore(s => s.sessionId)
  const stallId = useChatStore(s => s.guestIdentity ? undefined : s.sessions.find(row => row.sessionId === s.sessionId)?.stallId)
  const disabled = useChatStore(s => hostDisconnected(s) || s.historyLoading || s.phaseText === 'Cancelling…')
  const [pending, setPending] = useState<string>()
  if (!sessionId || !stallId) return null

  async function recover(sessionId: string, stallId: string) {
    const state = useChatStore.getState()
    if (state.guestIdentity || state.sessionId !== sessionId || hostDisconnected(state) || pending === stallId ||
      state.sessions.find(row => row.sessionId === sessionId)?.stallId !== stallId) return
    const scope = workspaceScope(state)
    setPending(stallId)
    try {
      await transport.recoverStall({ sessionId, stallId })
    } catch (error) {
      if (workspaceScope(useChatStore.getState()) !== scope) return
      const conflict = (error as { httpStatus?: number })?.httpStatus === 409
      pushToast(conflict ? '会话状态已变化，请查看最新进度' : '恢复失败：' + (error instanceof Error ? error.message : String(error)))
    } finally {
      setPending(id => id === stallId ? undefined : id)
      if (workspaceScope(useChatStore.getState()) === scope) void state.refreshSessions(1, { immediate: true })
    }
  }

  return (
    <div role="alert" className="mb-2 flex items-center gap-2 rounded-lg bg-gn-orange/10 px-3 py-1.5 text-xs text-gn-orange">
      <TriangleAlert size={15} aria-hidden className="shrink-0" />
      <span className="min-w-0 flex-1">已 5 分钟没有新进展</span>
      <button type="button" disabled={disabled || pending === stallId} onClick={() => void recover(sessionId, stallId)}
        className="min-h-8 shrink-0 rounded-md px-2 font-medium hover:bg-gn-orange/15 disabled:opacity-50">
        {pending === stallId ? '正在中断…' : '中断并继续'}
      </button>
    </div>
  )
}
