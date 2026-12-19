import { usePane } from '../../hooks/usePane'
import { useState } from 'react'
import { fmtTok } from '../../format'
import { contextUrgencyColor } from '../../theme/contextColor'
import { useCodexTheme } from '../../store/theme'
import { ProgressBar } from '../ui/ProgressBar'

/**
 * Context length chip — TUI context_bar "used / total" line, top-right.
 * Color follows the TUI urgency breakpoints (blend toward warning/error as
 * usage climbs). Hidden until the host reports a non-zero window.
 *
 * Hovered mirrors TUI context_bar: the tokens swap for a progress bar
 * filling the same width plus the 5-col percentage.
 * Clicked opens the /context modal (useUiStore overlay — same surface the
 * `/context` slash command drives) for the full breakdown.
 */
export function ContextChip({
  used,
  size,
  agentPct,
  thresholdPct,
  readonly = false,
  disabled = false,
}: {
  used?: number
  size?: number
  /** 访客（只读）：渲染成静态文本，不打开 /context 面板（该面板未挂载）。 */
  readonly?: boolean
  disabled?: boolean
  /** agent 自报的已用百分比（session_status.context_window.used_percentage）。
   *  有则以它为准：size 可能来自模型目录（猜测值），百分比是 agent 口径。 */
  agentPct?: number
  /** agent 的自动压缩阈值（session_status.context_window.auto_compact_threshold_percent）。 */
  thresholdPct?: number
}) {
  const { useUiStore } = usePane()
  const [hovered, setHovered] = useState(false)
  const codex = useCodexTheme()
  const openContext = useUiStore((s) => s.openOverlay)
  if (used == null || size == null || size <= 0) return null
  // TUI usage_percentage: clamped to 100 (used can transiently exceed the
  // window before auto-compact; the TUI never renders >100%). agent 自报值
  // 优先，缺失才按 used/size 推算。
  const pct = Math.min(100, agentPct != null && agentPct >= 0 ? agentPct : (used / size) * 100)
  // TUI default_breakpoints gradient (fg→accent_user→warning→error).
  const color = codex && pct < 70 ? 'var(--color-gn-muted)' : contextUrgencyColor(pct)
  // TUI context_bar: the default "used / total" string drives the hover
  // bar width (bar + gap + 5-col percentage keeps the line width stable).
  // Our compact fmtTok strings can be as short as "500/1M" (6 chars), which
  // would yield a zero-width bar — floor it so the bar is always visible.
  const defaultStr = `${fmtTok(used)}/${fmtTok(size)}`
  const barWidth = Math.max(6, defaultStr.length - 6)
  // Bar keeps the width the default "used / total" string would have taken
  // (TUI progress_bar_spans): filled cells in the urgency color, remaining
  // track in a dim shade, so both the used and the total parts stay visible.
  const pctStr = `${pct.toFixed(1)}%`.padStart(5, ' ')
  const readout = codex ? (
    <span className="inline-flex items-center gap-1.5 align-middle">
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden>
        <circle cx="8" cy="8" r="6" opacity="0.24" />
        <circle cx="8" cy="8" r="6" pathLength="100" strokeDasharray={[pct, 100].join(' ')} transform="rotate(-90 8 8)" />
      </svg>
      {fmtTok(used)} / {fmtTok(size)}
    </span>
  ) : defaultStr
  if (readonly) {
    return (
      <span
        className="shrink-0 whitespace-nowrap px-1 py-0.5 text-left font-mono text-[12px] leading-none tabular-nums"
        style={{ color }}
        title={`上下文 ${Math.round(pct)}% (${fmtTok(used)} / ${fmtTok(size)})`}
      >
        {readout}
      </span>
    )
  }
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => openContext({ kind: 'context' })}
      className={`shrink-0 cursor-pointer whitespace-nowrap rounded px-1 py-0.5 text-left font-mono text-[12px] leading-none tabular-nums hover:bg-gn-bg-highlight`}
      style={{ color }}
      title={`上下文 ${Math.round(pct)}% (${fmtTok(used)} / ${fmtTok(size)})${
        thresholdPct != null ? ` · 自动压缩阈值 ${Math.round(thresholdPct)}%` : ''
      } · 点击查看 /context 明细`}
      aria-label={`上下文 ${Math.round(pct)}% · 打开 /context 明细`}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
    >
      {hovered && !codex ? (
        <span className="inline-flex items-center gap-1.5">
          {/* Bar + gap + 5-col percentage keeps the chip width stable. */}
          <ProgressBar pct={pct} cols={barWidth} />
          <span className="text-gn-fg2">{pctStr}</span>
        </span>
      ) : (
        readout
      )}
    </button>
  )
}
