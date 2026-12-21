import { usePane } from '../../hooks/usePane'
import { CircleAlert } from 'lucide-react'
import { memo, useState } from 'react'
import { useCodexTheme } from '../../store/theme'
import { accentOpts } from '../../scrollback/accentOpts'
import { displayRowToEntry } from '../../scrollback/displayRow'
import type { DisplayRow } from '../../scrollback/verbGroup'
import { Accents, resolveBullet } from '../../theme/accents'
import { Glyphs } from '../../theme/glyphs'
import { Bullet, EntryShell } from './EntryShell'

export type GroupHeaderViewProps = {
  row: Extract<DisplayRow, { type: 'group_header' }>
  selected: boolean
  pendingFreeze: boolean
  now: number
  onToggle: (anchorId: string) => void
  dense?: boolean
  denseNext?: boolean
  densePrev?: boolean
  /** 新出现的块播放半透明淡入（主 scrollback 的实时 append）。 */
  enter?: boolean
  /** 迷你 scrollback 局部选中（缺省主 store selectEntry）。 */
  selectRow?: (id: string) => void
}

/** Group headers have no finish-flash — `now` clock ticks never re-render. */
function groupHeaderEqual(
  prev: GroupHeaderViewProps,
  next: GroupHeaderViewProps,
): boolean {
  return (
    prev.row === next.row &&
    prev.selected === next.selected &&
    prev.pendingFreeze === next.pendingFreeze &&
    prev.onToggle === next.onToggle &&
    prev.dense === next.dense &&
    prev.denseNext === next.denseNext &&
    prev.densePrev === next.densePrev &&
    prev.selectRow === next.selectRow
  )
}

export const GroupHeaderView = memo(function GroupHeaderView({
  row,
  selected,
  pendingFreeze,
  now,
  onToggle,
  dense = true,
  denseNext = false,
  densePrev = false,
  enter = false,
  selectRow,
}: GroupHeaderViewProps) {
  const { useChatStore } = usePane()
  const codex = useCodexTheme()
  const storeSelectEntry = useChatStore((s) => s.selectEntry)
  const selectEntry = selectRow ?? storeSelectEntry
  const e = displayRowToEntry(row)
  const [hovered, setHovered] = useState(false)
  // 聚合头只在首次挂载时入场：后续新成员并入同一段时标签会更新，
  // 但整行不该反复播淡入（成员自己会淡入或被折叠）。
  const [enterOnce] = useState(enter ?? false)
  const toggle = () => {
    selectEntry(row.id)
    onToggle(row.span.anchorId)
  }
  const shell = {
    e,
    selected,
    hovered,
    onHover: setHovered,
    onSelect: () => selectEntry(row.id),
    onFold: toggle,
    pendingFreeze,
    now,
    dense,
    denseNext,
    densePrev,
    enter: enterOnce,
  }
  const opts = accentOpts(e, selected, pendingFreeze, now, hovered)
  const bullet = resolveBullet(opts)
  // › when collapsed group is selected/hovered
  const showCaret = codex || selected || hovered
  const caret = !row.span.expanded && showCaret ? Glyphs.chevron : null
  // Expanded verb header uses ⌄ on hover (TUI point_down)
  const glyph =
    caret ||
    (row.span.expanded && showCaret
      ? Glyphs.chevronDown
      : Glyphs.diamondDotted)

  return (
    <EntryShell {...shell}>
      <button
        type="button"
        aria-expanded={row.span.expanded}
        onClick={(ev) => {
          ev.stopPropagation()
          toggle()
        }}
        className="flex w-full items-center gap-1.5 text-left py-0 text-[13px] leading-[1.35]"
      >
        <Bullet
          color={codex && row.label.failed ? 'var(--color-gn-muted)' : bullet.color}
          animated={bullet.animated && !caret}
          glyph={glyph}
        />
        <span
          className="min-w-0 truncate font-bold leading-[1.35]"
          style={{
            color: row.label.failed && !codex
              ? Accents.error
              : row.label.running
                ? Accents.running
                : 'var(--color-gn-gray)',
          }}
        >
          {row.label.text}
        </span>
        {codex && row.label.failed && (
          <CircleAlert size={13} className="shrink-0 text-gn-red" aria-label="部分工具调用失败" />
        )}
        {/* 官方 density 预览：聚合头右侧的彩色 diffstat（`+1 -1`）。
            增删都为 0（纯新建空文件）时不摆一对 0。 */}
        {row.label.diffstat &&
        (row.label.diffstat.insertions > 0 || row.label.diffstat.deletions > 0) ? (
          <span className="shrink-0 font-mono text-[12px] leading-[1.35]">
            <span className="text-gn-green">+{row.label.diffstat.insertions}</span>{' '}
            <span className="text-gn-red">-{row.label.diffstat.deletions}</span>
          </span>
        ) : null}
      </button>
    </EntryShell>
  )
}, groupHeaderEqual)
