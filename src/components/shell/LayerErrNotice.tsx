import { extension } from '../../store/chat/extensions'
import { useState } from 'react'
import { LoaderCircle, X } from 'lucide-react'
import { useChatStore } from '../../store/chat'
import type { LayerErr } from '../../store/chat/types'

/**
 * hub / host 层错误的顶栏提示——host 名字保持原样（前面加告警图标），
 * 错误文案单独一条跟在右边：桌面（≥ lg）贴在 host 切换器右侧的行内，
 * 窄屏独占一整行（消息断行显示）。
 *
 * - 带层级徽标 hub / host：一眼分清是中继还是这台 host 坏了；
 * - action 为 restart-agent 时提供「重启」按钮（杀进程 + 重新 boot +
 *   恢复上次会话），无需再钻进 host 菜单；
 * - 恢复事件（ready/busy/新回合/重连成功）自动清除对应层，也可手动 ✕。
 *
 * 布局：自身不定宽，由调用方（顶栏）决定宽度上限；桌面消息单行截断
 * （title 兜底全文），✕ / 重启按钮保持常驻可点。
 */
export function LayerErrNotice({
  layer,
  err,
  className,
  allowRestart = true,
}: {
  layer: 'hub' | 'host'
  err: LayerErr
  /** 摆放（行内 / 整行、宽度上限）由调用方的 flex 容器决定。 */
  className?: string
  /**
   * 访客只读壳传 false：`action === 'restart-agent'` 的「重启」按钮是写操作
   * （杀进程 + 重新 boot），访客点了只会被 hub 拒，所以不渲染。
   */
  allowRestart?: boolean
}) {
  const dismissNotice = useChatStore((s) => s.dismissNotice)
  const restartAllowed = useChatStore(s => extension(s, 'grok.restart'))
  const restartAgent = useChatStore((s) => s.restartAgent)
  const [restarting, setRestarting] = useState(false)

  const tone = err.level === 'error' ? 'text-gn-red' : 'text-gn-warning'

  const onRestart = async () => {
    if (restarting) return
    setRestarting(true)
    await restartAgent()
    setRestarting(false)
  }

  return (
    <div
      role="alert"
      className={`flex min-w-0 items-center gap-1.5 text-[12px] leading-tight ${tone} ${className ?? ''}`}
    >
      <span
        className={`shrink-0 rounded border px-1.5 font-mono text-[10px] font-bold uppercase leading-[16px] tracking-wider ${
          err.level === 'error'
            ? 'border-gn-red/50 bg-gn-red/25'
            : 'border-gn-warning/50 bg-gn-warning/25'
        }`}
      >
        {layer}
      </span>
      {/* 窄屏整行时撑满余宽换行显示；lg 回到行内：flex-initial +
          truncate 恢复单行截断（完整文案在 title）。 */}
      <span
        className="min-w-0 flex-1 break-words lg:flex-initial lg:truncate"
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
        className="shrink-0 rounded p-1.5 opacity-70 hover:bg-gn-bg-highlight hover:opacity-100 lg:p-0.5"
        title="关闭提示"
        aria-label="关闭提示"
      >
        <X size={11} aria-hidden />
      </button>
    </div>
  )
}
