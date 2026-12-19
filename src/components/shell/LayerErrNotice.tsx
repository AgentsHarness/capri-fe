import { usePane } from '../../hooks/usePane'
import { feature } from '../../store/chat/extensions'
import { useState } from 'react'
import { CircleAlert, LoaderCircle, TriangleAlert, X } from 'lucide-react'
import { useCodexTheme } from '../../store/theme'
import type { LayerErr } from '../../store/chat/types'

/**
 * hub / host 层错误的顶栏提示。
 *
 * - 带层级徽标 hub / host：一眼分清是中继还是这台 host 坏了；
 * - action 为 restart-agent 时提供「重启」按钮（杀进程 + 重新 boot +
 *   恢复上次会话），无需再钻进 host 菜单；
 * - 恢复事件（ready/busy/新回合/重连成功）自动清除对应层，也可手动 ✕。
 */
export function LayerErrNotice({
  layer,
  err,
  className,
  allowRestart = true,
}: {
  layer: 'hub' | 'host'
  err: LayerErr
  className?: string
  /**
   * 访客只读壳传 false：`action === 'restart-agent'` 的「重启」按钮是写操作
   * （杀进程 + 重新 boot），访客点了只会被 hub 拒，所以不渲染。
   */
  allowRestart?: boolean
}) {
  const { useChatStore } = usePane()
  const codex = useCodexTheme()
  const dismissNotice = useChatStore((s) => s.dismissNotice)
  const restartAllowed = useChatStore(s => !!feature(s, 'restart'))
  const restartAgent = useChatStore((s) => s.restartAgent)
  const [restarting, setRestarting] = useState(false)

  const tone = err.level === 'error' ? 'text-gn-red' : 'text-gn-warning'
  const AlertIcon = err.level === 'error' ? CircleAlert : TriangleAlert

  const onRestart = async () => {
    if (restarting) return
    setRestarting(true)
    await restartAgent()
    setRestarting(false)
  }

  return (
    <div
      role="alert"
      className={`flex min-w-0 items-center ${tone} ${
        codex ? 'gn-layer-notice' : `gap-1.5 text-[12px] leading-tight ${className ?? ''}`
      }`}
    >
      {codex ? (
        <span className="inline-flex shrink-0 items-center gap-1.5 font-semibold capitalize">
          <AlertIcon size={16} aria-hidden />
          {layer}
        </span>
      ) : (
        <span
          className={`shrink-0 rounded border px-1.5 font-mono text-[10px] font-bold uppercase leading-[16px] tracking-wider ${
            err.level === 'error'
              ? 'border-gn-red/50 bg-gn-red/25'
              : 'border-gn-warning/50 bg-gn-warning/25'
          }`}
        >
          {layer}
        </span>
      )}
      <span
        className={codex
          ? 'gn-layer-message min-w-0 max-h-[25cqh] overflow-y-auto overscroll-contain whitespace-pre-wrap wrap-anywhere text-gn-fg select-text'
          : 'min-w-0 flex-1 break-words lg:flex-initial lg:truncate'}
        title={err.message}
      >
        {err.message}
      </span>
      {restartAllowed && allowRestart && err.action === 'restart-agent' && (
        <button
          type="button"
          onClick={() => void onRestart()}
          disabled={restarting}
          className={`inline-flex shrink-0 items-center gap-1 rounded px-2 py-1 hover:bg-gn-bg-highlight disabled:cursor-not-allowed disabled:opacity-50 lg:px-1.5 lg:py-0.5 ${tone}`}
          title="杀掉当前 agent 进程并重新启动（恢复上次会话）"
        >
          {restarting ? <LoaderCircle size={11} className="animate-spin" aria-hidden /> : null}
          {restarting ? '重启中…' : '重启'}
        </button>
      )}
      <button
        type="button"
        onClick={dismissNotice}
        className="gn-layer-close shrink-0 rounded p-1.5 opacity-70 hover:bg-gn-bg-highlight hover:opacity-100 lg:p-0.5"
        title="关闭提示"
        aria-label="关闭提示"
      >
        <X size={codex ? 16 : 11} aria-hidden />
      </button>
    </div>
  )
}
