import { Fragment, memo, useCallback, useState } from 'react'
import type { ScrollEntry } from '../../api/types'
import type { ImageGalleryGroup } from '../../scrollback/imageGallery'
import { displayRowKey, spanContaining, type DisplayRow, type GroupSpan } from '../../scrollback/verbGroup'
import { ImageLightbox } from '../ui/ImageLightbox'
import { SelectionBox } from '../ui/SelectionBox'
import { EntryView, type EntryViewActions } from './EntryView'

export type ImageGalleryItem = ImageGalleryGroup & {
  kind: 'imgGroup'
  user: boolean
}

type Props = {
  item: ImageGalleryItem
  codex: boolean
  displayRows: DisplayRow[]
  spans: GroupSpan[]
  selectedId: string | null
  focusInScrollback: boolean
  pendingFreeze: boolean
  now: number
  rowDense: (row: DisplayRow) => boolean
  actions: EntryViewActions
  guest: boolean
  enteringIds: ReadonlySet<string>
  sessionCwd: string | undefined
}

/** 独立的图片画廊行：hover 与 lightbox 状态留在组件内，避免重渲整个 Scrollback。 */
export const ImageGalleryRow = memo(function ImageGalleryRow({
  item,
  codex,
  displayRows,
  spans,
  selectedId,
  focusInScrollback,
  pendingFreeze,
  now,
  rowDense,
  actions,
  guest,
  enteringIds,
  sessionCwd,
}: Props) {
  const [hovered, setHovered] = useState(false)
  const [previewIdx, setPreviewIdx] = useState<number | null>(null)
  const selected = focusInScrollback && item.rows.some(({ row }) => row.entry.id === selectedId)
  const onOpenImage = useCallback(
    (entryId: string) => {
      const idx = item.rows.findIndex(({ row: r }) => r.entry.id === entryId)
      if (idx >= 0) setPreviewIdx(idx)
    },
    [item],
  )
  return (
    <Fragment>
      <div
        data-origin={item.user ? 'user' : 'assistant'}
        className="gn-image-gallery relative flex flex-wrap items-end gap-1.5"
        onMouseEnter={codex ? undefined : () => setHovered(true)}
        onMouseLeave={codex ? undefined : () => setHovered(false)}
      >
        {!codex && (hovered || selected) && (
          <SelectionBox variant={selected ? 'selected' : 'hover'} />
        )}
        {item.rows.map(({ row, i }) => {
          const dense = rowDense(row)
          const densePrev = i > 0 && rowDense(displayRows[i - 1])
          const denseNext = i < displayRows.length - 1 && rowDense(displayRows[i + 1])
          return (
            <div key={displayRowKey(row)}>
              <EntryView
                e={row.entry as ScrollEntry}
                selected={row.entry.id === selectedId && focusInScrollback}
                pendingFreeze={pendingFreeze}
                now={now}
                inGroup={spanContaining(spans, row.index) != null}
                dense={dense}
                densePrev={densePrev}
                denseNext={denseNext}
                actions={actions}
                mini={false}
                onOpenImage={onOpenImage}
                noFrame
                galleryItem
                readonly={guest}
                enter={enteringIds.has(row.entry.id)}
                isLive={false}
                cwd={sessionCwd}
              />
            </div>
          )
        })}
      </div>
      {previewIdx !== null ? (
        <ImageLightbox
          images={item.images}
          index={previewIdx}
          onClose={() => setPreviewIdx(null)}
        />
      ) : null}
    </Fragment>
  )
})
