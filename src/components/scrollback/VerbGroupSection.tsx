import { useCallback, useRef, type ReactNode } from 'react'
import type { DisplayRow } from '../../scrollback/verbGroup'
import { AnimatedCollapse } from '../ui/AnimatedCollapse'
import { GroupHeaderView } from './GroupHeaderView'

type HeaderRow = Extract<DisplayRow, { type: 'group_header' }>

/**
 * 折叠组容器：
 * - 展开态组头在容器内自动 sticky，滚过长分组时停在顶栏 / 吸顶提问下方；
 * - 组内成员由单个 AnimatedCollapse 承载展开/收起高度过渡（展开落定后释放为
 *   height:auto / overflow:visible，不与组内单条折叠动画互搏、也不裁切选框）；
 * - 收起时若吸顶头已越过停靠线，先把视口对齐回组头位置，避免组头飞出视口上方。
 */
export function VerbGroupSection({
  row,
  selected,
  pendingFreeze,
  now,
  onToggle,
  dense,
  densePrev,
  denseNext,
  enter,
  selectRow,
  expandedBody,
  collapsedBody,
}: {
  row: HeaderRow
  selected: boolean
  pendingFreeze: boolean
  now: number
  onToggle: (anchorId: string) => void
  dense?: boolean
  densePrev?: boolean
  denseNext?: boolean
  enter?: boolean
  selectRow?: (id: string) => void
  /** 展开态下的组成员行。 */
  expandedBody: ReactNode
  /** 折叠态下仍需保持可见的成员行（手动展开的成员、预览停留行或混合收起的残影）。 */
  collapsedBody: ReactNode
}) {
  const sectionRef = useRef<HTMLDivElement>(null)
  const expanded = row.span.expanded
  const hasCollapsedBody = collapsedBody != null

  const handleToggle = useCallback(
    (anchorId: string) => {
      if (expanded) {
        const section = sectionRef.current
        const box = section?.closest<HTMLElement>('[data-scrollback-box], [data-group-sticky-scroll]')
        if (section && box) {
          const dockOffset =
            Number.parseFloat(getComputedStyle(section).getPropertyValue('--gn-group-sticky-top')) || 0
          const dockY = box.getBoundingClientRect().top + dockOffset
          const sectionTop = section.getBoundingClientRect().top
          if (sectionTop < dockY - 1) {
            box.scrollTop += sectionTop - dockY
          }
        }
      }
      onToggle(anchorId)
    },
    [expanded, onToggle],
  )

  return (
    <div
      ref={sectionRef}
      data-verb-group={row.span.anchorId}
      data-expanded={expanded ? '1' : undefined}
      className="gn-verb-group"
    >
      <div
        data-verb-group-header=""
        data-expanded={expanded ? '1' : undefined}
        className="gn-verb-group-header"
      >
        <GroupHeaderView
          row={row}
          selected={selected}
          pendingFreeze={pendingFreeze}
          now={now}
          onToggle={handleToggle}
          dense={dense}
          densePrev={densePrev}
          denseNext={denseNext}
          enter={enter}
          selectRow={selectRow}
        />
      </div>
      <AnimatedCollapse
        open={expanded}
        // 收起后组内若仍留有常驻可见行（如组内某条工具被手动展开），立即卸载旧整组快照以免重复渲染。
        animate={expanded || !hasCollapsedBody}
        settleAuto
        className="gn-group-body"
      >
        {expanded ? expandedBody : null}
      </AnimatedCollapse>
      {!expanded && collapsedBody}
    </div>
  )
}
