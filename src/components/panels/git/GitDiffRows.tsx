import {
  numberDiffBlock,
  splitHunkHeader,
  visibleDiffBlocks,
  type DiffHunkBlock,
  type DiffRowKind,
} from '../../../lib/gitPanel'
import { Spinner } from '../../ui/Spinner'

export function DiffRowView({
  kind,
  text,
  oldLine,
  newLine,
  wrap = false,
}: {
  kind: DiffRowKind
  text: string
  oldLine?: number
  newLine?: number
  wrap?: boolean
}) {
  if (kind === 'header') {
    return (
      <div className="bg-gn-bg-dark/40 px-3 py-0.5 font-mono text-[11px] text-gn-cyan/80">
        {text}
      </div>
    )
  }
  if (kind === 'hunk') {
    return (
      <div className="bg-gn-bg-base/50 px-3 py-0.5 font-mono text-[11px] text-gn-muted">
        {text}
      </div>
    )
  }
  const bg =
    kind === 'insert'
      ? 'var(--color-gn-diff-ins-bg)'
      : kind === 'delete'
        ? 'var(--color-gn-diff-del-bg)'
        : undefined
  const fg =
    kind === 'insert'
      ? 'var(--color-gn-diff-ins-fg)'
      : kind === 'delete'
        ? 'var(--color-gn-diff-del-fg)'
        : 'var(--color-gn-fg2)'
  const sign = kind === 'insert' ? '+' : kind === 'delete' ? '−' : ' '
  const hasLineNums = oldLine !== undefined || newLine !== undefined
  return (
    <div
      className="flex font-mono text-[12px] leading-[1.45] hover:brightness-110"
      style={{ background: bg }}
    >
      {hasLineNums && (
        <span
          aria-hidden
          className="flex shrink-0 select-none border-r border-gn-prompt-border/25 text-right text-[10.5px] tabular-nums text-gn-gutter/75"
        >
          <span className="w-8 px-1">{oldLine ?? ''}</span>
          <span className="w-8 px-1">{newLine ?? ''}</span>
        </span>
      )}
      <span
        aria-hidden
        className="w-5 shrink-0 select-none text-center font-semibold opacity-75"
        style={{ color: fg }}
      >
        {sign}
      </span>
      <span
        className={`min-w-0 flex-1 pr-3 ${wrap ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'}`}
        style={{ color: fg }}
      >
        {text || ' '}
      </span>
    </div>
  )
}

/** 渲染统一 diff 块列表：自动跳过冗余 File Header，提供行号栏、横向滚动与可选按块暂存。 */
export function DiffBlockList({
  blocks,
  wrap = false,
  canStageHunk = false,
  busy = false,
  stagingHunkHeader,
  onStageHunk,
}: {
  blocks: DiffHunkBlock[]
  wrap?: boolean
  canStageHunk?: boolean
  busy?: boolean
  stagingHunkHeader?: string
  onStageHunk?: (block: DiffHunkBlock) => void
}) {
  const shown = visibleDiffBlocks(blocks)
  return (
    <div className="divide-y divide-gn-prompt-border/30">
      {shown.map((block, bi) => {
        const numbered = numberDiffBlock(block)
        const showHeader = block.header !== 'File Header' && block.header !== 'Changes'
        const { range, context } = splitHunkHeader(block.header)
        const stageable = canStageHunk && onStageHunk && block.header.startsWith('@@ ')
        const isStaging = stagingHunkHeader === block.header
        return (
          <div key={bi} className="bg-gn-bg-dark">
            {showHeader && (
              <div className="flex items-center justify-between gap-2 border-b border-gn-prompt-border/35 bg-gn-bg-base/75 px-3 py-1">
                <div className="flex min-w-0 items-center gap-2 font-mono text-[11px]">
                  <span className="shrink-0 text-gn-cyan/90 select-all">{range}</span>
                  {context && (
                    <span className="min-w-0 truncate text-gn-muted/80" title={context}>
                      {context}
                    </span>
                  )}
                </div>
                {stageable && (
                  <button
                    type="button"
                    onClick={() => onStageHunk(block)}
                    disabled={busy}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-gn-green/35 bg-gn-green/10 px-2 py-0.5 text-[10.5px] font-medium text-gn-green transition-colors hover:bg-gn-green/20 disabled:cursor-not-allowed disabled:opacity-40"
                    title="将此块改动加入暂存区"
                  >
                    {isStaging ? <Spinner size={10} /> : null}
                    暂存此块
                  </button>
                )}
              </div>
            )}
            <div className={wrap ? 'w-full' : 'overflow-x-auto'}>
              <div className={wrap ? 'w-full' : 'min-w-full w-fit'}>
                {numbered.map((r, ri) => (
                  <DiffRowView
                    key={ri}
                    kind={r.kind}
                    text={r.text}
                    oldLine={r.oldLine}
                    newLine={r.newLine}
                    wrap={wrap}
                  />
                ))}
              </div>
            </div>
          </div>
        )
      })}
    </div>
  )
}
