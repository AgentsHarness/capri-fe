import { useState } from 'react'
import { ChevronDown, ChevronRight, Minus, Plus, RotateCcw } from 'lucide-react'
import { Spinner } from '../../ui/Spinner'
import { splitPath, statusBadge, type StatusRow } from '../../../lib/gitPanel'

export function ChangeGroup({
  title,
  count,
  tone,
  action,
  children,
}: {
  title: string
  count: number
  tone: 'green' | 'yellow' | 'red'
  action?: React.ReactNode
  children: React.ReactNode
}) {
  const [open, setOpen] = useState(true)
  if (count === 0) return null
  const toneClass =
    tone === 'green' ? 'text-gn-green' : tone === 'yellow' ? 'text-gn-yellow' : 'text-gn-red'
  const dotClass =
    tone === 'green' ? 'bg-gn-green' : tone === 'yellow' ? 'bg-gn-yellow' : 'bg-gn-red'
  return (
    <section>
      <div className="sticky top-0 z-[1] flex items-center gap-1 border-b border-gn-prompt-border/35 bg-gn-bg-base/95 px-2 py-0.5 backdrop-blur-sm">
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          aria-label={`${open ? '折叠' : '展开'}${title}`}
          className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1 py-1.5 text-left hover:bg-gn-bg-highlight/60 sm:py-1"
        >
          {open ? (
            <ChevronDown size={12} className="shrink-0 text-gn-muted" />
          ) : (
            <ChevronRight size={12} className="shrink-0 text-gn-muted" />
          )}
          <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotClass}`} aria-hidden />
          <span className={`text-[11px] font-semibold ${toneClass}`}>{title}</span>
          <span className="rounded bg-gn-bg-dark/60 px-1.5 py-px font-mono text-[10px] tabular-nums text-gn-muted">
            {count}
          </span>
        </button>
        {action}
      </div>
      {open ? <div className="space-y-0.5 px-1.5 py-1">{children}</div> : null}
    </section>
  )
}

export function FileRow({
  row,
  selected,
  armed,
  busy,
  busyOp,
  onSelect,
  onStage,
  onUnstage,
  onDiscard,
}: {
  row: StatusRow
  selected: boolean
  armed: boolean
  busy: boolean
  /** 当前在飞的操作名（`stage <path>` / `unstage <path>` / `discard <path>`）。 */
  busyOp?: string
  onSelect: () => void
  onStage?: () => void
  onUnstage?: () => void
  onDiscard?: (e: React.MouseEvent) => void
}) {
  const { fileName, dirPath } = splitPath(row.path)
  const statusConfig = statusBadge(row)
  const stageOp = busyOp === `stage ${row.path}` || busyOp === `unstage ${row.path}`
  const discardOp = busyOp === `discard ${row.path}`
  const actionsAlwaysVisible = selected || armed || stageOp || discardOp
  return (
    <div
      className={`group flex items-center gap-1 rounded-md px-1.5 transition-colors ${
        selected ? 'bg-gn-bg-highlight text-gn-fg' : 'hover:bg-gn-bg-hover/70'
      }`}
    >
      <button
        type="button"
        aria-current={selected || undefined}
        onClick={onSelect}
        className="flex min-h-9 min-w-0 flex-1 items-center gap-2 py-1.5 text-left sm:min-h-0"
        title={row.path}
      >
        <span
          className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border font-mono text-[9.5px] font-bold ${statusConfig.className}`}
          title={statusConfig.title}
        >
          {statusConfig.label}
        </span>
        <span className="min-w-0 flex-1 truncate font-mono text-[12px] sm:text-[11.5px]">
          <span className={selected ? 'font-semibold text-gn-fg' : 'font-medium text-gn-fg'}>
            {fileName}
          </span>
          {dirPath ? <span className="ml-1.5 text-[10.5px] text-gn-muted/75">{dirPath}</span> : null}
        </span>
        {(row.additions > 0 || row.deletions > 0) && (
          <span className="flex shrink-0 items-center gap-1 font-mono text-[10px] tabular-nums">
            {row.additions > 0 && <span className="text-gn-diff-ins-fg">+{row.additions}</span>}
            {row.deletions > 0 && <span className="text-gn-diff-del-fg">−{row.deletions}</span>}
          </span>
        )}
      </button>

      {onDiscard && (
        <div
          className={`flex shrink-0 items-center gap-0.5 transition-opacity ${
            actionsAlwaysVisible
              ? 'opacity-100'
              : 'opacity-100 sm:opacity-65 sm:group-hover:opacity-100 sm:group-focus-within:opacity-100'
          }`}
        >
          {row.status === 'staged' ? (
            <button
              type="button"
              disabled={busy}
              aria-label="unstage"
              onClick={(e) => {
                e.stopPropagation()
                onUnstage?.()
              }}
              className="flex h-7 w-7 items-center justify-center rounded-md text-gn-muted transition-colors hover:bg-gn-bg-dark/60 hover:text-gn-fg disabled:opacity-40 sm:h-6 sm:w-6"
              title="取消暂存"
            >
              {stageOp ? <Spinner size={12} /> : <Minus size={13} />}
            </button>
          ) : (
            <button
              type="button"
              disabled={busy}
              aria-label="stage"
              onClick={(e) => {
                e.stopPropagation()
                onStage?.()
              }}
              className="flex h-7 w-7 items-center justify-center rounded-md text-gn-green transition-colors hover:bg-gn-green/20 disabled:opacity-40 sm:h-6 sm:w-6"
              title="暂存"
            >
              {stageOp ? <Spinner size={12} /> : <Plus size={13} />}
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            aria-label={armed ? '确认？' : 'discard'}
            onClick={onDiscard}
            className={`flex items-center justify-center rounded-md transition-colors disabled:opacity-40 ${
              armed
                ? 'h-7 border border-gn-red/40 bg-gn-diff-del-bg px-1.5 text-[10.5px] font-medium text-gn-red sm:h-6'
                : 'h-7 w-7 text-gn-muted hover:bg-gn-diff-del-bg hover:text-gn-red sm:h-6 sm:w-6'
            }`}
            title={armed ? '再次点击确认丢弃更改' : '丢弃更改'}
          >
            {discardOp ? <Spinner size={12} /> : armed ? '确认？' : <RotateCcw size={12} />}
          </button>
        </div>
      )}
    </div>
  )
}
