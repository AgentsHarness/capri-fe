import { memo, useCallback, useMemo } from 'react'
import type { ScrollEntry } from '../../api/types'
import { withAbsorbingRows } from '../../scrollback/absorbLayout'
import { appendImageRow } from '../../scrollback/imageGallery'
import {
  displayRowKey,
  isDensePackable,
  spanContaining,
  type DisplayRow,
  type GroupSpan,
} from '../../scrollback/verbGroup'
import { AbsorbingEntryRow } from './AbsorbingEntryRow'
import { EntryView, type EntryViewActions } from './EntryView'
import { ImageGalleryRow, type ImageGalleryItem } from './ImageGalleryRow'
import type { AbsorbingEntry } from './useAbsorbingEntries'
import { VerbGroupSection } from './VerbGroupSection'

type LayoutItem =
  | { kind: 'row'; row: DisplayRow; i: number }
  | { kind: 'ghost'; ghost: AbsorbingEntry }
  | ImageGalleryItem

type Props = {
  entries: ScrollEntry[]
  displayRows: DisplayRow[]
  absorbingEntries: AbsorbingEntry[]
  spans: GroupSpan[]
  previewPatches: Map<string, Partial<ScrollEntry>>
  lastAssistantIndex: number
  selectedId: string | null
  focusInScrollback: boolean
  pendingFreeze: boolean
  liveTurn: boolean
  liveEntryId: string | null
  sessionCwd: string | undefined
  now: number
  codex: boolean
  guest: boolean
  occupied: boolean
  actions: EntryViewActions
  onToggleGroup: (anchorId: string) => void
  enteringIds: ReadonlySet<string>
  groupEnteringIds: ReadonlySet<string>
}

/**
 * Scrollback 条目列表：隔绝滚动/吸顶状态（pinned / navActiveId / loadingVisible），
 * 避免滚动过程中对整段历史执行不必要的 reconcile。
 */
export const ScrollbackRows = memo(function ScrollbackRows({
  entries,
  displayRows,
  absorbingEntries,
  spans,
  previewPatches,
  lastAssistantIndex,
  selectedId,
  focusInScrollback,
  pendingFreeze,
  liveTurn,
  liveEntryId,
  sessionCwd,
  now,
  codex,
  guest,
  occupied,
  actions,
  onToggleGroup,
  enteringIds,
  groupEnteringIds,
}: Props) {
  const rowDense = useCallback(
    (row: DisplayRow): boolean => {
      if (row.type === 'group_header') return true
      const patch = previewPatches.get(row.entry.id)
      const rendered = patch ? ({ ...row.entry, ...patch } as ScrollEntry) : row.entry
      return isDensePackable(rendered)
    },
    [previewPatches],
  )

  const withGhosts = useMemo(() => {
    const items: LayoutItem[] = []
    for (let i = 0; i < displayRows.length; i++) {
      const row = displayRows[i]
      const last = items[items.length - 1]
      if (row.type === 'entry' && row.entry.kind === 'image') {
        const previousUser = last?.kind === 'imgGroup' ? last.user
          : last?.kind === 'row' && last.row.type === 'entry' && last.row.entry.kind === 'user'
        const user = row.entry.role ? row.entry.role === 'user' : previousUser
        if (last?.kind === 'imgGroup' && (!codex || last.user === user)) {
          appendImageRow(last, row, i)
          continue
        }
        const group = appendImageRow(undefined, row, i)
        items.push({ ...group, kind: 'imgGroup', user })
        continue
      }
      items.push({ kind: 'row', row, i })
    }
    return withAbsorbingRows(
      items,
      absorbingEntries,
      (item) =>
        item.kind === 'row'
          ? [displayRowKey(item.row)]
          : item.kind === 'imgGroup'
            ? item.rows.map(({ row }) => displayRowKey(row))
            : [],
      (ghost) => ({ kind: 'ghost' as const, ghost }),
    )
  }, [displayRows, absorbingEntries, codex])

  const groupEnter = (span: { range: { start: number; end: number } }) => {
    for (let i = span.range.start; i < span.range.end; i++) {
      if (enteringIds.has(entries[i].id)) return true
    }
    return false
  }

  const renderItem = (item: typeof withGhosts[number], inVerbGroupBody = false) => {
    if (item.kind === 'ghost') {
      return (
        <AbsorbingEntryRow
          key={`absorb_${item.ghost.entry.id}`}
          ghost={item.ghost}
          pendingFreeze={pendingFreeze}
          now={now}
        />
      )
    }
    if (item.kind === 'row') {
      const { row, i } = item
      const dense = rowDense(row)
      const densePrev = i > 0 && rowDense(displayRows[i - 1])
      const denseNext = i < displayRows.length - 1 && rowDense(displayRows[i + 1])
      if (row.type === 'group_header') {
        return null
      }
      return (
        <EntryView
          key={displayRowKey(row)}
          e={row.entry}
          selected={row.entry.id === selectedId && focusInScrollback}
          showActionsByDefault={!liveTurn && i === lastAssistantIndex}
          pendingFreeze={pendingFreeze}
          now={now}
          inGroup={spanContaining(spans, row.index) != null}
          dense={dense}
          densePrev={densePrev}
          denseNext={denseNext}
          patch={previewPatches.get(row.entry.id)}
          actions={actions}
          mini={false}
          readonly={guest || occupied}
          enter={
            enteringIds.has(row.entry.id) ||
            (!inVerbGroupBody && groupEnteringIds.has(row.entry.id))
          }
          isLive={row.entry.id === liveEntryId}
          cwd={sessionCwd}
        />
      )
    }
    return (
      <ImageGalleryRow
        key={item.key}
        item={item}
        codex={codex}
        displayRows={displayRows}
        spans={spans}
        selectedId={selectedId}
        focusInScrollback={focusInScrollback}
        pendingFreeze={pendingFreeze}
        now={now}
        rowDense={rowDense}
        actions={actions}
        guest={guest}
        enteringIds={enteringIds}
        sessionCwd={sessionCwd}
      />
    )
  }

  const rows = []
  for (let i = 0; i < withGhosts.length; i++) {
    const item = withGhosts[i]
    if (item.kind === 'row' && item.row.type === 'group_header') {
      const headerRow = item.row
      const { span } = headerRow
      const spanEntryIds = new Set<string>()
      for (let idx = span.range.start; idx < span.range.end; idx++) {
        if (entries[idx]) spanEntryIds.add(entries[idx].id)
      }
      const groupItems: Array<typeof withGhosts[number]> = []
      while (i + 1 < withGhosts.length) {
        const cand = withGhosts[i + 1]
        const belongs =
          (cand.kind === 'row' &&
            cand.row.type === 'entry' &&
            cand.row.index >= span.range.start &&
            cand.row.index < span.range.end) ||
          (cand.kind === 'ghost' && spanEntryIds.has(cand.ghost.entry.id))
        if (!belongs) break
        groupItems.push(cand)
        i++
      }
      const idx = item.i
      const dense = rowDense(headerRow)
      const densePrev = idx > 0 && rowDense(displayRows[idx - 1])
      const denseNext = idx < displayRows.length - 1 && rowDense(displayRows[idx + 1])
      const renderedChildren = groupItems.length > 0
        ? groupItems.map((child) => renderItem(child, span.expanded))
        : null
      rows.push(
        <VerbGroupSection
          key={displayRowKey(headerRow)}
          row={headerRow}
          selected={headerRow.id === selectedId && focusInScrollback}
          pendingFreeze={pendingFreeze}
          now={now}
          onToggle={onToggleGroup}
          dense={dense}
          densePrev={densePrev}
          denseNext={denseNext}
          enter={groupEnter(span)}
          expandedBody={span.expanded ? renderedChildren : null}
          collapsedBody={!span.expanded ? renderedChildren : null}
        />,
      )
      continue
    }
    const next = withGhosts[i + 1]
    if (codex && item.kind === 'row' && item.row.type === 'entry' && item.row.entry.kind === 'user'
      && next?.kind === 'imgGroup' && next.user) {
      rows.push(
        <div key={displayRowKey(item.row)} className="gn-user-with-gallery">
          {renderItem(item)}
          {renderItem(next)}
        </div>,
      )
      i++
    } else {
      rows.push(renderItem(item))
    }
  }
  return rows
})
