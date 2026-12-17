import { useState } from 'react'
import { Square } from 'lucide-react'
import { useChatStore } from '../../store/chat'
import { useCodexTheme } from '../../store/theme'
import { Spinner } from '../ui/Spinner'

/** TUI 状态行和浅色对话工具栏共用取消入口，保留子代理选择流程。 */
export function StopTurnButton() {
  const codex = useCodexTheme()
  const [cancelling, setCancelling] = useState(false)
  return (
    <button
      type="button"
      title="停止当前回合"
      aria-label={codex ? '停止当前回合' : undefined}
      disabled={cancelling}
      onClick={async () => {
        setCancelling(true)
        try {
          await useChatStore.getState().requestCancelTurn()
        } finally {
          setCancelling(false)
        }
      }}
      className={codex
        ? 'gn-submit'
        : 'rounded px-1.5 py-[2px] text-gn-gray hover:bg-gn-bg-highlight hover:text-gn-red min-h-6 sm:min-h-0 disabled:cursor-not-allowed disabled:opacity-40'}
    >
      {cancelling ? <Spinner size={11} /> : codex ? <Square size={12} fill="currentColor" /> : '[stop]'}
    </button>
  )
}
