import { desktopPane, type PaneScope } from '../paneScope'
import { queueFor } from '../promptQueue'
import { uiFor } from '../ui'
import { resetToolFillCache } from './historyFill'
import { resetSessionState } from './reset'
import { chatFor } from './store'
import { streamFor } from './stream'
import { clearSubagentTurnAnchors } from './subagentView'
import { toolsFor } from './tools'

/**
 * 关闭分屏面板时释放其 transport、监听器与 store 中持有的会话大对象，
 * 使 WeakMap 中的 PaneScope 关联数据可被及时瘦身或回收。
 * desktopPane 永不销毁。
 */
export function disposePane(scope: PaneScope, opts?: { disconnect?: boolean }): void {
  if (scope === desktopPane) return
  const disconnect = opts?.disconnect !== false
  const transport = scope.transport as Partial<{
    dispose: (disconnect?: boolean) => void
    disconnect: () => void
  }>
  if (typeof transport.dispose === 'function') transport.dispose(disconnect)
  else if (disconnect) transport.disconnect?.()
  const { useChatStore } = chatFor(scope)
  resetSessionState(
    useChatStore.setState,
    { hosts: [], sessions: [], workspaces: [], completedNotices: {} },
    scope,
  )
  resetToolFillCache(scope)
  toolsFor(scope).clearSuppressedTools()
  streamFor(scope).clearStreamBuf()
  clearSubagentTurnAnchors(scope)
  queueFor(scope).usePromptQueue.getState().switchSession(undefined, true)
  uiFor(scope).useUiStore.getState().closeOverlay()
}
