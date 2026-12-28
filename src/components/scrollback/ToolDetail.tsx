/**
 * Expanded tool-call body — field layout mirrors xai-grok-pager tool blocks
 * (read line-gutter content, execute stdout panel, edit diff, search matches…).
 */
import { usePane } from '../../hooks/usePane'
import type { ToolCall } from '../../api/types'
import { Fragment, memo, useMemo, useState } from 'react'
import { createModuleHook } from '../../hooks/useLazyModule'
import { Check, Circle, X } from 'lucide-react'
import {
  EXEC_FIRST,
  EXEC_LAST,
  INLINE_MAX,
  READ_FIRST,
  READ_LAST,
  detailIsEmpty,
  discoveredToolAction,
  extractToolDetail,
  hunkGapSeparator,
  toolBodyOmitted,
  truncateLines,
  type AskUserQaPair,
  type DiffLine,
  type ToolDetail as Detail,
} from '../../scrollback/toolDetail'
import { readImageSrc, toolImages } from '../../scrollback/toolImages'
import { toolResultNote } from '../../scrollback/toolResult'
import { makeRelativePath, mcpTitleizeSegment } from '../../scrollback/toolPaths'
import { IconGlyph } from '../ui/IconGlyph'
import { ZoomableImage } from '../ui/ImageLightbox'
import { AssistantImage } from '../ui/AssistantImage'
import { EditFile } from './EditFiles'
import { AssistantLink } from '../ui/AssistantLink'
import { OmittedToolBody } from './LiteToolFill'
import { fmtBytes } from '../../format'
import { Ansi } from '../ui/Ansi'
import type { CommandTone } from '../../scrollback/highlightCommand'

const useHighlightCommand = createModuleHook(() => import('../../scrollback/highlightCommand'))

/**
 * Full-viewer page size for long stdout / read / edit bodies.
 * Only the expanded viewer path pages by this; inline truncation still uses
 * EXEC_FIRST/LAST, READ_FIRST/LAST, INLINE_MAX from toolDetail.ts.
 * Keep small (≤250) so mobile DOM stays light — load-more adds one page at a time.
 */
const VIEWER_PAGE_LINES = 200

/** Command tones → theme tokens. Not the markdown Tokyo Night hexes
 *  (those wash out on grokday). */
const TONE_COLOR: Record<CommandTone, string> = {
  keyword: 'var(--color-gn-purple)',
  builtin: 'var(--color-gn-cyan)',
  command: 'var(--color-gn-blue)',
  flag: 'var(--color-gn-teal)',
  operator: 'var(--color-gn-magenta)',
  path: 'var(--color-gn-path)',
  string: 'var(--color-gn-green)',
  comment: 'var(--color-gn-muted)',
  number: 'var(--color-gn-orange)',
  variable: 'var(--color-gn-yellow)',
}

function ShellCommand({ command }: { command: string }) {
  const [mod] = useHighlightCommand(!!command)
  // Output streams re-render this row; the command string usually doesn't.
  const spans = useMemo(() => mod?.highlightCommand(command), [mod, command])
  if (!spans) {
    return (
      <span className="min-w-0 flex-1 whitespace-pre-wrap break-all text-gn-fg">{command}</span>
    )
  }
  return (
    <span className="min-w-0 flex-1 whitespace-pre-wrap break-all text-gn-fg">
      {spans.map((span, i) =>
        span.tone ? (
          <span
            key={i}
            style={{
              color: TONE_COLOR[span.tone],
              ...(span.tone === 'comment' ? { fontStyle: 'italic' } : null),
            }}
          >
            {span.text}
          </span>
        ) : (
          <span key={i}>{span.text}</span>
        ),
      )}
    </span>
  )
}

/** TUI web_search `MAX_INLINE_SOURCES` — domains shown before "+N more". */
const MAX_INLINE_SOURCES = 3

function MoreLinesButton({
  total,
  visible,
  onMore,
}: {
  total: number
  visible: number
  onMore: () => void
}) {
  return (
    <button
      type="button"
      onClick={onMore}
      className="block w-full px-2 py-1 text-left font-mono text-[11px] text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg"
    >
      … +{total - visible} lines (click to load more)
    </button>
  )
}

type Props = {
  raw: ToolCall
  kindName?: string
  /** When true, show full content (TUI Expanded); else Truncated windows. */
  full?: boolean
  /**
   * Additional same-file edits merged into this row (TUI
   * collapsed_edit_blocks=true). Rendered after the main raw with a gap.
   */
  mergedRaws?: ToolCall[]
  className?: string
  bodyOmitted?: boolean
  /** 手动补全入口（无坐标时不给）；补全态决定按钮显隐与 [重试]。 */
  onLoad?: () => void
  loadState?: 'loading' | 'error' | 'filled'
}

export const ToolDetail = memo(function ToolDetail({
  raw, kindName, full = false, mergedRaws, className, bodyOmitted, onLoad, loadState,
}: Props) {
  const d = useMemo(() => extractToolDetail(raw, kindName), [raw, kindName])
  const images = useMemo(() => toolImages(raw), [raw])
  const note = useMemo(() => toolResultNote(raw, images.length > 0), [raw, images.length])
  const imageOnly = images.length > 0 && d.kind === 'generic' && detailIsEmpty(d)
  // Only edit rows merge (store-side rule); guard kind anyway.
  const extras = useMemo(
    () => (mergedRaws ?? []).map((r) => extractToolDetail(r, kindName)).filter((x): x is Extract<Detail, { kind: 'edit' }> => x.kind === 'edit'),
    [mergedRaws, kindName],
  )
  // lite 只裁正文、不改行数：正文没补回来时「空」不代表没有内容，各分支的
  const omitted = bodyOmitted ?? toolBodyOmitted(raw)
  if (omitted && !images.length && detailIsEmpty(d) && extras.length === 0) {
    return <OmittedToolBody className={className ?? 'mt-1'} onLoad={onLoad} loadState={loadState} />
  }
  return (
    <div
      className={`min-w-0 font-ui text-[12.5px] leading-[1.45] ${className ?? 'mt-1'}`}
    >
      {d.kind === 'edit' ? (
        <EditBody d={d} full={full} extra={extras} />
      ) : imageOnly ? null : (
        <DetailBody d={d} full={full} />
      )}
      {images.map(({ data, mimeType }, i) => (
        d.kind === 'read' && d.media === 'image' && d.content === data && i === 0 ? null : (
          <ZoomableImage key={i} src={`data:${mimeType};base64,${data}`} mimeType={mimeType}
            className="mx-auto max-h-[55cqh] max-w-full rounded object-contain" />
        )
      ))}
      {note && <MetaLine><span className="break-all whitespace-pre-wrap">{note}</span></MetaLine>}
    </div>
  )
})

function DetailBody({ d, full }: { d: Detail; full: boolean }) {
  switch (d.kind) {
    case 'read':
      return <ReadBody d={d} full={full} />
    case 'execute':
      return <ExecuteBody d={d} full={full} />
    case 'edit':
      return <EditBody d={d} full={full} />
    case 'search':
      return <SearchBody d={d} />
    case 'list_dir':
      return <ListDirBody d={d} full={full} />
    case 'fetch':
      return <FetchBody d={d} full={full} />
    case 'web_search':
      return <WebSearchBody d={d} full={full} />
    case 'search_tool':
      return <SearchToolBody d={d} />
    case 'use_tool':
      return <UseToolBody d={d} full={full} />
    case 'generic':
      return <GenericBody d={d} full={full} />
  }
}

// ── shared chrome ────────────────────────────────────────────────────

function Panel({
  children,
  className = '',
  full = false,
}: {
  children: React.ReactNode
  className?: string
  /** Viewer mode: no max-height (outer dialog scrolls). */
  full?: boolean
}) {
  // TUI panel_background(theme.bg_dark) for content previews
  return (
    <div
      className={`${full ? '' : 'max-h-72 overflow-auto'} bg-gn-bg-dark px-0 py-0.5 ${className}`}
    >
      {children}
    </div>
  )
}

function ErrorLine({ text }: { text: string }) {
  return (
    <div
      className="whitespace-pre-wrap break-words py-0.5"
      style={{ color: 'var(--color-gn-accent-error)' }}
    >
      <Ansi text={text} />
    </div>
  )
}

function MetaLine({ children }: { children: React.ReactNode }) {
  return <div className="px-0.5 py-0.5 text-[12px] text-gn-muted">{children}</div>
}

function KvRows({ rows }: { rows: { key: string; value: string }[] }) {
  if (!rows.length) return null
  return (
    <div className="space-y-0.5 py-0.5">
      {rows.map((r) => (
        <div key={r.key} className="flex min-w-0 gap-1 font-mono text-[12px]">
          <span className="shrink-0 text-gn-muted">{r.key}:</span>
          <span className="min-w-0 flex-1 whitespace-pre-wrap break-all text-gn-fg">
            {r.value}
          </span>
        </div>
      ))}
    </div>
  )
}

function StdoutPanel({
  text,
  full,
  first,
  last,
}: {
  text: string
  full: boolean
  first: number
  last: number
}) {
  const display = useMemo(() => {
    const raw = text.replace(/\n$/, '').split('\n')
    const { lines } = full ? { lines: raw } : truncateLines(raw, first, last || 0)
    // last=0 means head-only truncate
    return !full && last === 0 && raw.length > first
      ? [...raw.slice(0, first), `… +${raw.length - first} lines`]
      : lines
  }, [text, full, first, last])
  // Full view (viewer) with a very long output: page the rows instead of
  // mounting all of them at once.
  const [visible, setVisible] = useState(VIEWER_PAGE_LINES)
  const showMore = visible < display.length
  const rows = showMore ? display.slice(0, visible) : display
  return (
    <Panel full={full}>
      {rows.map((line, i) => (
        <div
          key={i}
          className={`px-2 font-mono text-[12px] leading-[1.4] whitespace-pre-wrap break-all ${
 line.startsWith('… +') ? 'text-gn-muted' : 'text-gn-fg'
          }`}
        >
          {line.startsWith('… +') ? (
            line
          ) : (
            <Ansi text={line || ' '} />
          )}
        </div>
      ))}
      {showMore && (
        <MoreLinesButton
          total={display.length}
          visible={visible}
          onMore={() =>
            setVisible((v) => Math.min(v + VIEWER_PAGE_LINES, display.length))
          }
        />
      )}
    </Panel>
  )
}

// ── read ─────────────────────────────────────────────────────────────

function ReadBody({
  d,
  full,
}: {
  d: Extract<Detail, { kind: 'read' }>
  full: boolean
}) {
  // Full view (viewer) with a very long file: page the rows instead of
  // mounting all of them at once. Unconditional hook (early returns below).
  const [visible, setVisible] = useState(VIEWER_PAGE_LINES)
  const { rows, gutterW } = useMemo(() => {
    if (!d.content || d.media === 'image' || d.media === 'pdf' || d.error || d.workspacePath) {
      return { rows: [] as Array<{ no?: number; text: string; ellipsis?: boolean }>, gutterW: 1 }
    }
    const base = d.lineStart ?? 1
    const rawLines = d.content.replace(/\n$/, '').split('\n')
    const total = rawLines.length
    const w = String(base + Math.max(total - 1, 0)).length
    if (!full && total > READ_FIRST + READ_LAST) {
      const head: Array<{ no?: number; text: string; ellipsis?: boolean }> = rawLines.slice(0, READ_FIRST).map((text, i) => ({ no: base + i, text }))
      const tailStart = total - READ_LAST
      const tail: Array<{ no?: number; text: string; ellipsis?: boolean }> = rawLines.slice(tailStart).map((text, i) => ({ no: base + tailStart + i, text }))
      return { rows: [...head, { text: `… +${total - READ_FIRST - READ_LAST} lines`, ellipsis: true }, ...tail], gutterW: w }
    }
    return { rows: rawLines.map((text, i): { no?: number; text: string; ellipsis?: boolean } => ({ no: base + i, text })), gutterW: w }
  }, [d.content, d.media, d.error, d.workspacePath, d.lineStart, full])
  if (d.error) return <ErrorLine text={d.error} />
  if (d.workspacePath) {
    const href = encodeURIComponent(d.workspacePath)
    if (d.media !== 'image') return <AssistantLink href={href}>查看当前文件</AssistantLink>
    return (
      <div className="[&_img]:mx-auto [&_img]:max-h-[55cqh] [&_img]:object-contain">
        <AssistantImage src={href} />
      </div>
    )
  }
  if (d.media === 'image') {
    const src =
      readImageSrc(d.content, d.imageMime) ??
      (d.imageUri && /^https?:\/\//i.test(d.imageUri) ? d.imageUri : undefined)
    if (!src) return null
    return (
      <div className="bg-gn-bg-dark px-0 py-1">
        <ZoomableImage src={src} mimeType={d.imageMime} alt="read image"
          className="mx-auto max-h-[55cqh] max-w-full rounded object-contain" />
      </div>
    )
  }
  // (N pages)/(pdf)/(empty) 同样只在行头后缀显示；正文没有可画的内容。
  if (d.media === 'pdf' || !d.content) return null
  const showMore = visible < rows.length
  const shown = showMore ? rows.slice(0, visible) : rows

  return (
    <Panel full={full}>
      {shown.map((r, i) =>
        r.ellipsis ? (
          <div key={i} className="px-2 font-mono text-[11px] text-gn-muted">
            {r.text}
          </div>
        ) : (
          <div key={i} className="flex font-mono text-[12px] leading-[1.4]">
            <span
              className="shrink-0 select-none pr-2 text-right text-gn-gray-dim tabular-nums"
              style={{ width: `${gutterW + 1}ch` }}
            >
              {r.no}
            </span>
            <span className="min-w-0 flex-1 whitespace-pre-wrap break-all text-gn-fg">
              {r.text || ' '}
            </span>
          </div>
        ),
      )}
      {showMore && (
        <MoreLinesButton
          total={rows.length}
          visible={visible}
          onMore={() => setVisible((v) => Math.min(v + VIEWER_PAGE_LINES, rows.length))}
        />
      )}
    </Panel>
  )
}

// ── execute ──────────────────────────────────────────────────────────

function ExecuteBody({
  d,
  full,
}: {
  d: Extract<Detail, { kind: 'execute' }>
  full: boolean
}) {
  return (
    <div className="space-y-1">
      {/* Secondary $ command when description is the collapsed title.
          TUI shell_command_line: "$ " (dim) + command — keep a real gap so
          mono fonts don't glue the dollar to the first token. */}
      {d.description && d.command ? (
        <div className="flex min-w-0 items-center gap-1.5 font-mono text-[12.5px] leading-[1.45]">
          {/* Same ICON_COL as scrollback so $ lines up under ◆ / ⌄. */}
          <IconGlyph glyph="$" color="var(--color-gn-gray-dim)" />
          <ShellCommand command={d.command} />
        </div>
      ) : null}

      {/* TUI execute.rs：只在 output 为空时才渲染错误行；有输出时不追加
          红色 exit-code/error 行（错误信息已在行头后缀）。 */}
      {d.error && !d.output ? <ErrorLine text={d.error} /> : null}

      {d.output ? (
        <StdoutPanel text={d.output} full={full} first={EXEC_FIRST} last={EXEC_LAST} />
      ) : null}
    </div>
  )
}

// ── edit ─────────────────────────────────────────────────────────────

function EditBody({
  d,
  full,
  extra = [],
}: {
  d: Extract<Detail, { kind: 'edit' }>
  full: boolean
  /** Additional merged same-file edits (collapsed_edit_blocks row). */
  extra?: Array<Extract<Detail, { kind: 'edit' }>>
}) {
  if (d.fileCount && d.fileCount > 1 && detailIsEmpty(d)) return null
  if (d.files && (d.files.length > 1 || d.files[0]?.oldPath || !d.lines.length)) {
    return d.files.map(file => (
      <EditFile key={file.path} file={file}><EditHunkPanel d={file} full={full} /></EditFile>
    ))
  }
  const all = [d, ...extra]
  const ins = all.reduce((s, x) => s + x.insertions, 0)
  const del = all.reduce((s, x) => s + x.deletions, 0)
  return (
    <div className="space-y-0.5">
      {(ins > 0 || del > 0) && (
        <MetaLine>
          <span style={{ color: 'var(--color-gn-diff-ins-fg)' }}>+{ins}</span>
          {' '}
          <span style={{ color: 'var(--color-gn-diff-del-fg)' }}>−{del}</span>
        </MetaLine>
      )}
      {all.map((x, i) => (
        <Fragment key={i}>
          {i > 0 && (
            // TUI 合并块同样用 hunk_gap_lines 计算被跳过的不变行数。
            <div className="py-0.5 text-center font-mono text-[11px] text-gn-gutter">
              {hunkGapSeparator(all[i - 1].lines, all[i].lines)}
            </div>
          )}
          <EditHunkPanel d={x} full={full} />
        </Fragment>
      ))}
    </div>
  )
}

function EditHunkPanel({
  d,
  full,
}: {
  d: Pick<Extract<Detail, { kind: 'edit' }>, 'lines' | 'error' | 'output'>
  full: boolean
}) {
  const [visible, setVisible] = useState(VIEWER_PAGE_LINES)
  if (d.error) return <ErrorLine text={d.error} />
  if (d.output) return <StdoutPanel text={d.output} full={full} first={INLINE_MAX} last={0} />
  if (!d.lines.length) return <MetaLine>(no diff)</MetaLine>

  // TUI edit.rs Truncated/Expanded 走同一条 render_diff_hunks_core 路径全量
  // 渲染（只受视口预算约束）；@@ hunk 头行也从不上屏（@@ 只存在于补丁文本，
  // toolDetail 产出保留 header 行供未来复制补丁用）。
  const lines = d.lines.filter((l) => l.kind !== 'header')
  const showMore = visible < lines.length
  const shown = showMore ? lines.slice(0, visible) : lines

  const gutterW = Math.max(
    2,
    ...shown.map((l) => String(l.newNo ?? l.oldNo ?? 0).length),
  )

  return (
    <>
      <Panel full={full}>
        {shown.map((l, i) => (
          <DiffRow key={i} line={l} gutterW={gutterW} />
        ))}
        {showMore && (
          <MoreLinesButton
            total={lines.length}
            visible={visible}
            onMore={() =>
              setVisible((v) => Math.min(v + VIEWER_PAGE_LINES, lines.length))
            }
          />
        )}
      </Panel>
    </>
  )
}

function DiffRow({ line, gutterW }: { line: DiffLine; gutterW: number }) {
  // TUI render_diff_hunks_core 从不渲染 @@ hunk 头行。
  if (line.kind === 'header') {
    return null
  }
  if (line.kind === 'gap') {
    return (
      <div className="px-2 font-mono text-[11px] text-gn-muted">{line.text}</div>
    )
  }
  const bg =
    line.kind === 'insert'
      ? 'var(--color-gn-diff-ins-bg)'
      : line.kind === 'delete'
        ? 'var(--color-gn-diff-del-bg)'
        : undefined
  const fg =
    line.kind === 'insert'
      ? 'var(--color-gn-diff-ins-fg)'
      : line.kind === 'delete'
        ? 'var(--color-gn-diff-del-fg)'
        : 'var(--color-gn-fg2)'
  const sign = line.kind === 'insert' ? '+' : line.kind === 'delete' ? '−' : ' '
  const no = line.newNo ?? line.oldNo
  return (
    <div className="flex font-mono text-[12px] leading-[1.4]" style={{ background: bg }}>
      <span
        className="shrink-0 select-none pr-1 text-right text-gn-gray-dim tabular-nums"
        style={{ width: `${gutterW + 1}ch` }}
      >
        {no ?? ''}
      </span>
      <span className="shrink-0 select-none px-0.5" style={{ color: fg }}>
        {sign}
      </span>
      <span className="min-w-0 flex-1 whitespace-pre-wrap break-all" style={{ color: fg }}>
        {line.text || ' '}
      </span>
    </div>
  )
}

// ── search ───────────────────────────────────────────────────────────

function SearchBody({ d }: { d: Extract<Detail, { kind: 'search' }> }) {
  const { useChatStore } = usePane()
  // TUI `make_relative_path`: grep result paths are stored cwd-relative.
  const cwd = useChatStore((s) => s.historyCwd ?? s.cwd)
  const rel = (p: string) => makeRelativePath(p, cwd)
  if (d.error) return <ErrorLine text={d.error} />

  const modeLabel =
    d.outputMode === 'files' ? 'files' : d.outputMode === 'count' ? 'count' : 'pattern'
  const meta: { k: string; v: string }[] = [{ k: 'mode', v: modeLabel }]
  if (d.fileType) meta.push({ k: 'type', v: d.fileType })
  if (d.caseInsensitive) meta.push({ k: 'case-insensitive', v: 'true' })
  if (d.multiline) meta.push({ k: 'multiline', v: 'true' })

  const hasResults = d.fileMatches.length > 0 || d.filePaths.length > 0

  return (
    <div className="space-y-1">
      <MetaLine>
        {meta.map((p, i) => (
          <span key={p.k}>
            {i > 0 ? <span className="text-gn-muted">, </span> : null}
            <span className="text-gn-muted">{p.k}: </span>
            <span className="text-gn-fg">{p.v}</span>
          </span>
        ))}
      </MetaLine>

      {!hasResults && d.matchCount === 0 ? <MetaLine>(no results)</MetaLine> : null}

      {d.fileMatches.map((fm, i) => (
        <Panel key={i} className={i > 0 ? 'mt-1' : ''} full>
          <div
            className="px-2 font-mono text-[12px]"
            style={{ color: 'var(--color-gn-path)' }}
          >
            {rel(fm.path)}
          </div>
          {fm.matches.map((m, j) => (
            <div key={j} className="flex px-2 font-mono text-[12px] leading-[1.4]">
              <span className="w-10 shrink-0 text-right text-gn-muted tabular-nums">
                {m.lineNumber}
              </span>
              <span className={`min-w-0 flex-1 pl-2 whitespace-pre-wrap break-all ${m.context ? 'text-gn-muted' : 'text-gn-fg'}`}>
                {m.content.trimEnd()}
              </span>
            </div>
          ))}
        </Panel>
      ))}

      {d.fileMatches.length === 0 &&
        d.filePaths.map((p, i) => (
          <div
            key={i}
            className="px-2 font-mono text-[12px]"
            style={{ color: 'var(--color-gn-path)' }}
          >
            {rel(p)}
          </div>
        ))}
    </div>
  )
}

// ── list dir ─────────────────────────────────────────────────────────

function ListDirBody({
  d,
  full,
}: {
  d: Extract<Detail, { kind: 'list_dir' }>
  full: boolean
}) {
  if (d.error) return <ErrorLine text={d.error} />
  if (!d.output) return <MetaLine>(empty)</MetaLine>
  // TUI list_dir.rs：Truncated/Expanded 都全量渲染所有行（仅视口滚动裁剪），
  // first=Infinity 表示不给 StdoutPanel 截断窗口。
  return <StdoutPanel text={d.output} full={full} first={Infinity} last={0} />
}

// ── fetch ────────────────────────────────────────────────────────────

function FetchBody({
  d,
  full,
}: {
  d: Extract<Detail, { kind: 'fetch' }>
  full: boolean
}) {
  if (d.error) return <ErrorLine text={d.error} />
  const meta: string[] = []
  if (d.statusCode != null) meta.push(`status ${d.statusCode}`)
  if (d.contentType) meta.push(d.contentType)
  if (d.bytes != null) meta.push(fmtBytes(d.bytes))
  return (
    <div className="space-y-1">
      {meta.length ? <MetaLine>{meta.join(' · ')}</MetaLine> : null}
      {d.output && (
        <StdoutPanel text={d.output} full={full} first={INLINE_MAX} last={0} />
      )}
    </div>
  )
}

// ── web search ───────────────────────────────────────────────────────

function WebSearchBody({
  d,
  full,
}: {
  d: Extract<Detail, { kind: 'web_search' }>
  full: boolean
}) {
  if (d.error) return <ErrorLine text={d.error} />
  // TUI sources_line: deduplicated domains, first 3 inline, rest counted.
  const shown = d.sites.slice(0, MAX_INLINE_SOURCES)
  const remaining = Math.max(0, d.sites.length - MAX_INLINE_SOURCES)
  return (
    <div className="space-y-1">
      {d.content && (
        <StdoutPanel text={d.content} full={full} first={INLINE_MAX} last={0} />
      )}
      {shown.length > 0 ? (
        <div className="px-1 text-[12px] text-gn-muted">
          {'  '}Sources:{' '}
          <span className="text-gn-fg">{shown.join(', ')}</span>
          {remaining > 0 ? ` (+${remaining} more)` : ''}
        </div>
      ) : null}
      {d.citations.length > 0 ? (
        <div className="space-y-0.5 px-1">
          {/* TUI citation 可 OpenLink —— 这里用原生 <a> 新开标签页。 */}
          {d.citations.map((c, i) => (
            <a
              key={i}
              href={c}
              target="_blank"
              rel="noreferrer"
              title={c}
              className="block truncate font-mono text-[11px] text-gn-link"
            >
              {i + 1}. {c}
            </a>
          ))}
        </div>
      ) : null}
    </div>
  )
}

// ── search tool discovery ────────────────────────────────────────────

/**
 * TUI SearchToolCallBlock body: numbered rows of `Action  Server`, both halves
 * title-cased, server ghosted. The action drops the trusted `server__` prefix.
 */
function SearchToolBody({ d }: { d: Extract<Detail, { kind: 'search_tool' }> }) {
  if (d.error) return <ErrorLine text={d.error} />
  if (!d.results.length) return <MetaLine>(no results)</MetaLine>
  return (
    <div className="space-y-0.5 py-0.5">
      {d.results.map((t, i) => (
        <div key={`${t.name}-${i}`} className="px-2 font-mono text-[12px] leading-[1.4]">
          <span className="mr-2 text-gn-muted">{i + 1}.</span>
          <span className="font-bold text-gn-fg">
            {mcpTitleizeSegment(discoveredToolAction(t))}
          </span>
          {t.server ? (
            <span className="ml-2 text-gn-gray-dim">{mcpTitleizeSegment(t.server)}</span>
          ) : null}
        </div>
      ))}
    </div>
  )
}

// ── use tool ─────────────────────────────────────────────────────────

function UseToolBody({
  d,
  full,
}: {
  d: Extract<Detail, { kind: 'use_tool' }>
  full: boolean
}) {
  return (
    <div className="space-y-1">
      <KvRows rows={d.args} />
      {/* TUI use_tool.rs：error 出现就渲染红行（失败时 toolDetail 已把原始
          output 挪进 error，正文不会再有 output，不存在双显）。 */}
      {d.error ? <ErrorLine text={d.error} /> : null}
      {d.output ? (
        <StdoutPanel text={d.output} full={full} first={INLINE_MAX} last={0} />
      ) : null}
    </div>
  )
}

// ── ask user ─────────────────────────────────────────────────────────

/**
 * AskUserQuestion 问答结构化渲染：
 * - 编号题干 `N. question`（+ 可选 `[多选]` 标记）
 * - 候选选项列表（若有），高亮已被用户选中的选项
 * - 用户最终选择（`→ answer`）与用户自定义输入备注（`用户输入：notes`）
 * - 取消状态显示 `(已取消 / 用户放弃回答)`，未作答显示 `(no answer)`
 */
function AskUserQaBody({ pairs }: { pairs: AskUserQaPair[] }) {
  return (
    <div className="space-y-2 py-0.5">
      {pairs.map((p, i) => {
        const indent = `${String(i + 1).length + 2}ch`
        const hasOptions = p.options && p.options.length > 0
        const selectedAnswers = p.selected ?? p.answer?.split(',').map(label => label.trim()) ?? []

        return (
          <div key={i} className="px-2 space-y-1.5 font-mono text-[12px] leading-[1.4]">
            {/* 题干行 */}
            <div className="flex min-w-0 items-start">
              <span className="shrink-0 whitespace-pre text-gn-muted">{`${i + 1}. `}</span>
              <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-gn-fg font-medium">
                {p.question}
              </span>
              {p.multiSelect ? (
                <span className="ml-2 shrink-0 rounded bg-gn-bg-highlight px-1.5 py-0.5 text-[10px] text-gn-muted font-normal">
                  多选
                </span>
              ) : null}
            </div>

            {/* 候选选项列表 */}
            {hasOptions ? (
              <div className="space-y-0.5" style={{ paddingLeft: indent }}>
                {p.options!.map((opt, optIdx) => {
                  const isSelected = !p.cancelled && selectedAnswers.includes(opt.label)

                  return (
                    <div
                      key={optIdx}
                      className={`flex items-start gap-1.5 rounded px-1.5 py-0.5 text-[11.5px] ${
                        isSelected
                          ? 'bg-gn-accent-user/10 text-gn-fg'
                          : 'text-gn-muted hover:bg-gn-bg-highlight/40'
                      }`}
                    >
                      <div className="mt-0.5 shrink-0">
                        {isSelected ? (
                          <Check className="h-3.5 w-3.5 text-gn-accent-user" />
                        ) : (
                          <Circle className="h-3 w-3 text-gn-gray-dim" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <span className={isSelected ? 'font-semibold text-gn-accent-user' : ''}>
                          {opt.label}
                        </span>
                        {opt.description ? (
                          <p className="text-[10.5px] text-gn-muted/80 leading-normal">
                            {opt.description}
                          </p>
                        ) : null}
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : null}

            {/* 用户回答与输入呈现 */}
            {p.cancelled ? (
              <div
                className="flex items-center gap-1.5 text-[11.5px] text-gn-gray-dim"
                style={{ paddingLeft: indent }}
              >
                <X className="h-3.5 w-3.5 text-gn-red/70" />
                <span>(已取消 / 用户放弃回答)</span>
              </div>
            ) : p.answer ? (
              <div className="space-y-1" style={{ paddingLeft: indent }}>
                <div
                  className="flex min-w-0"
                  style={{ color: 'var(--color-gn-accent-user)' }}
                >
                  <span className="shrink-0 font-bold whitespace-pre">{'→ '}</span>
                  <span className="min-w-0 flex-1 whitespace-pre-wrap break-words font-semibold">
                    {p.answer}
                  </span>
                </div>
                {p.notes ? (
                  <div className="flex items-start gap-1.5 rounded bg-gn-bg-highlight/50 px-2 py-1 text-[11.5px] text-gn-fg">
                    <span className="shrink-0 font-medium text-gn-muted">用户输入：</span>
                    <span className="min-w-0 flex-1 whitespace-pre-wrap break-words font-mono">
                      {p.notes}
                    </span>
                  </div>
                ) : null}
              </div>
            ) : (
              <div className="whitespace-pre text-gn-gray-dim" style={{ paddingLeft: indent }}>
                (no answer)
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}

// ── generic ──────────────────────────────────────────────────────────

function GenericBody({
  d,
  full,
}: {
  d: Extract<Detail, { kind: 'generic' }>
  full: boolean
}) {
  // AskUserQuestion 问答输出（TUI other.rs）：问答行替代 stdout，与 TUI 一样
  // 不再原样输出工具结果文本。
  if (d.qaPairs?.length) return <AskUserQaBody pairs={d.qaPairs} />
  return (
    <div className="space-y-1">
      <KvRows rows={d.inputArgs} />
      {d.error && !d.output ? <ErrorLine text={d.error} /> : null}
      {d.output ? (
        <StdoutPanel text={d.output} full={full} first={INLINE_MAX} last={0} />
      ) : !d.inputArgs.length ? (
        <MetaLine>(no output)</MetaLine>
      ) : null}
    </div>
  )
}
