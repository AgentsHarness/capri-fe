import { usePane } from '../../hooks/usePane'
import { native } from '../../api/rpc/native'
import { nativeFor, nativeScope } from '../../store/chat/native'
import { useEffect, useState } from 'react'
import { Square } from 'lucide-react'
import { hostDisconnected } from '../../store/chat/runtimes'
import { useCodexTheme } from '../../store/theme'
import { Spinner } from '../ui/Spinner'

/** TUI 状态行和浅色对话工具栏共用取消入口，保留子代理选择流程。 */
export function StopTurnButton() {
  const { paneScope, pushToast, useChatStore } = usePane()
  const { runNative } = nativeFor(paneScope)
  const codex = useCodexTheme()
  const scope = useChatStore(s => nativeScope(s, native.stopRetry))
  const retrying = useChatStore(s => s.retrying)
  const recovering = useChatStore(s => s.retrying === undefined && !!nativeScope(s, native.retryState))
  useEffect(() => {
    if (!scope || !recovering) return
    const controller = new AbortController()
    void runNative(scope, native.retryState, {}, controller.signal).then(state => {
      if (!controller.signal.aborted && useChatStore.getState().retrying === undefined && (state as { retrying?: boolean }).retrying) {
        useChatStore.setState({ retrying: true })
      }
    }).catch(() => { /* Live status will also report the next retry. */ })
    return () => controller.abort()
  }, [runNative, useChatStore, scope, recovering])
  const retry = scope && retrying
  const label = retry ? '停止重试' : '停止当前回合'
  const disconnected = useChatStore(hostDisconnected)
  const [cancelling, setCancelling] = useState(false)
  return (
    <button
      type="button"
      title={label}
      aria-label={label}
      disabled={cancelling || disconnected}
      onClick={async () => {
        setCancelling(true)
        try {
          if (retry) await runNative(scope, native.stopRetry)
          else await useChatStore.getState().requestCancelTurn()
        } catch (error) {
          pushToast(String(error), { type: 'error' })
        } finally {
          setCancelling(false)
        }
      }}
      className={retry
        ? 'min-h-8 shrink-0 whitespace-nowrap rounded-full bg-gn-bg-highlight px-2.5 text-xs text-gn-fg hover:text-gn-red disabled:opacity-50'
        : codex ? 'gn-submit'
        : 'rounded px-1.5 py-[2px] text-gn-gray hover:bg-gn-bg-highlight hover:text-gn-red min-h-6 sm:min-h-0 disabled:cursor-not-allowed disabled:opacity-40'}
    >
      {cancelling ? <Spinner size={11} /> : retry ? '停止重试' : codex ? <Square size={12} fill="currentColor" /> : '[stop]'}
    </button>
  )
}
