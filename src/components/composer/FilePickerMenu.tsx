import { useEffect, useRef } from 'react'
import { useCodexTheme } from '../../store/theme'
import { FileSearch, FileText } from 'lucide-react'
import type { FileSearchMatch } from '../../store/chat'
import { menuRowClass } from '../ui/menuRow'

/** Workspace path matches for the current @ query. */
export function FilePickerMenu({
  query,
  matches,
  done,
  total,
  selected,
  onHover,
  onPick,
}: {
  query: string
  matches: FileSearchMatch[]
  done: boolean
  total?: number
  selected: number
  onHover: (i: number) => void
  onPick: (path: string) => void
}) {
  const codex = useCodexTheme()
  const listRef = useRef<HTMLDivElement>(null)

  // Keep the highlighted row visible while ↑/↓ walks the list.
  useEffect(() => {
    const el = listRef.current?.querySelector('[data-sel="1"]')
    el?.scrollIntoView({ block: 'nearest' })
  }, [selected, matches.length])

  const showList = query.length > 0

  return (
    <div className="absolute bottom-full left-0 right-0 z-40 mb-1 gn-popover gn-suggestions">
      <div className="flex items-center justify-between gap-2 border-b border-gn-prompt-border px-3 py-1.5">
        <span className="text-[11px] font-bold text-gn-fg2">文件</span>
        {/* 位置/返回数放表头右侧（与斜杠菜单同一处），服务端还有更多时带上
            总数；没有结果可数时才回落到触发说明。 */}
        {showList && matches.length > 0 ? (
          <span className="shrink-0 font-mono text-[10px] text-gn-gray-dim">
            {Math.min(selected + 1, matches.length)}/{matches.length}
            {total != null && total > matches.length ? ` 共 ${total}` : ''}
          </span>
        ) : (
          <span className="min-w-0 truncate text-[10px] text-gn-muted">@ 前缀触发</span>
        )}
      </div>
      <div ref={listRef} className="gn-no-scrollbar max-h-56 overflow-y-auto touch-pan-y overscroll-contain">
        {!showList ? (
          <div className="px-3 py-3 text-[11px] text-gn-muted">
            输入以过滤文件（相对工作目录路径）
          </div>
        ) : matches.length === 0 ? (
          <div className="px-3 py-3 text-[11px] text-gn-muted">
            {done ? (
              <>没有匹配的文件</>
            ) : (
              <span className="inline-flex items-center gap-1.5">
                <FileSearch size={11} className="animate-pulse text-gn-muted" />
                搜索中…
              </span>
            )}
          </div>
        ) : (
          matches.map((m, i) => (
            <button
              key={`${m.path}:${i}`}
              type="button"
              data-sel={i === selected ? '1' : '0'}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => onHover(i)}
              onClick={() => onPick(m.path)}
              className={menuRowClass(i === selected)}
            >
              {codex ? <FileMatch match={m} /> : <span
                className={`min-w-0 flex-1 truncate font-mono text-[12px] leading-[18px] ${
 i === selected ? 'text-gn-fg' : 'text-gn-fg2'
                }`}
              >
                <MatchPath path={m.path} matched={m.matchedIndices} />
              </span>}
            </button>
          ))
        )}
      </div>
    </div>
  )
}

function FileMatch({ match }: { match: FileSearchMatch }) {
  const { path, matchedIndices } = match
  const start = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\')) + 1
  const matched = matchedIndices?.filter(i => i >= start).map(i => i - start)
  return (
    <span className="gn-file-match" title={path}>
      <FileText size={16} aria-hidden />
      <span className="truncate"><MatchPath path={path.slice(start)} matched={matched} /></span>
      {start > 0 && <span className="truncate text-gn-muted">{path.slice(0, start)}</span>}
    </span>
  )
}

/**
 * Path text with the fuzzy-matched characters highlighted (TUI renders
 * matched char runs emphasized). Indices beyond the path length (should
 * not happen) are skipped defensively.
 */
function MatchPath({
  path,
  matched,
}: {
  path: string
  matched?: number[]
}) {
  if (!matched || matched.length === 0) return <>{path}</>
  const set = new Set(matched)
  const out: React.ReactNode[] = []
  let run: string[] = []
  let inMatch = false
  const flush = (key: number) => {
    if (run.length === 0) return
    const text = run.join('')
    out.push(
      inMatch ? (
        <span key={key} className="font-bold text-gn-cyan">
          {text}
        </span>
      ) : (
        <span key={key}>{text}</span>
      ),
    )
    run = []
  }
  for (let i = 0; i < path.length; i++) {
    const m = set.has(i)
    if (m !== inMatch) {
      flush(i)
      inMatch = m
    }
    run.push(path[i])
  }
  flush(path.length)
  return <>{out}</>
}
