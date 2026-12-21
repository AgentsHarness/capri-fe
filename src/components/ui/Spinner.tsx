import { LoaderCircle } from 'lucide-react'
import { useSessionSpinner } from '../../hooks/sessionState'
import { useCodexTheme } from '../../store/theme'
import { SPINNER_FRAMES, SPINNER_INTERVAL_MS } from '../../theme/glyphs'

// 历史回放会占用主线程。把所有字符排成一列，合成器每次平移一行，
// 既保留原来的字符和节奏，也不用定时器重渲染整个滚动区。
export function HistorySpinner({ active = true }: { active?: boolean }) {
  return (
    <span aria-hidden className="block h-[1em] overflow-hidden leading-none">
      <span
        className="gn-history-spinner block whitespace-pre"
        style={{
          animationDuration: `${SPINNER_INTERVAL_MS * SPINNER_FRAMES.length}ms`,
          animationTimingFunction: `steps(${SPINNER_FRAMES.length})`,
          animationPlayState: active ? 'running' : 'paused',
        }}
      >
        {SPINNER_FRAMES.join('\n')}
      </span>
    </span>
  )
}

export function SessionSpinner() {
  const codex = useCodexTheme()
  const frame = useSessionSpinner(!codex)
  return codex ? <Spinner /> : SPINNER_FRAMES[frame]
}

/**
 * 按钮内的等待转圈（请求已发出、等回执）。
 *
 * 统一用 CSS 自转的 `LoaderCircle`：与仓库其它「在飞」提示（状态芯片、
 * 目录选择器）同一形状；按钮宽度由父级 `min-w` / 固定文案撑住，图标
 * 不改变行高。纯文本动作（`InlineAction`）走字符帧，那里见方的方括号
 * 里放 SVG 会撑破基线。
 */
export function Spinner({
  size = 12,
  className = '',
}: {
  size?: number
  className?: string
}) {
  return (
    <LoaderCircle
      size={size}
      strokeWidth={2.5}
      aria-hidden
      className={`shrink-0 animate-spin ${className}`}
    />
  )
}
