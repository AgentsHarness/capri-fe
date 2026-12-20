import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { Check, Plus, X } from 'lucide-react'
import { KEY } from '../../lib/keys'
import { loadJSON, saveJSON } from '../../lib/storage'
import { maxPanes, paneLabel, type SplitTask } from '../../store/chat/splitTasks'
import { workspaceGroupLabel } from '../../store/historyGroups'
import { desktopPane } from '../../store/paneScope'
import { uiFor } from '../../store/ui'
import { PaneTaskStatus, type Pane } from './SplitPane'

type Position = { left: number; top: number }
type Drag = {
  pointerId: number
  startX: number
  startY: number
  origin: Position
  bounds: DOMRect
  latest?: Position
}

function FloatingButton({ pane, number, waiting, onOpen }: {
  pane: Pane
  number: number
  waiting: boolean
  onOpen: () => void
}) {
  const settingsOpen = uiFor(pane.scope).useUiStore(state => state.overlay?.kind === 'settings')
  const area = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const drag = useRef<Drag | null>(null)
  const moved = useRef(false)
  const [position, setPosition] = useState(() => {
    const saved = loadJSON<Position | null>(KEY.mobilePanePosition, null)
    if (saved && Number.isFinite(saved.left) && Number.isFinite(saved.top) &&
      saved.left >= 0 && saved.left <= 1 && saved.top >= 0 && saved.top <= 1) return saved
    return { left: 1, top: 0.67 }
  })

  useLayoutEffect(() => {
    const viewport = window.visualViewport
    const element = area.current
    if (!viewport || !element) return
    const place = () => {
      element.style.left = viewport.offsetLeft + 'px'
      element.style.top = viewport.offsetTop + 'px'
      element.style.width = viewport.width + 'px'
      element.style.height = viewport.height + 'px'
    }
    place()
    viewport.addEventListener('resize', place)
    viewport.addEventListener('scroll', place)
    return () => {
      viewport.removeEventListener('resize', place)
      viewport.removeEventListener('scroll', place)
    }
  }, [])

  return (
    <div ref={area} hidden={settingsOpen} className="pointer-events-none fixed inset-0 z-40">
      <div ref={track} className="gn-pane-drag-area absolute">
        <button type="button" aria-label="切换实例" aria-haspopup="dialog" title="切换实例"
          style={{ left: position.left * 100 + '%', top: position.top * 100 + '%' }}
          className="pointer-events-auto absolute grid size-12 touch-none select-none place-items-center rounded-full border border-gn-prompt-border bg-gn-bg-base font-ui text-gn-fg shadow-lg active:bg-gn-bg-highlight"
          onPointerDown={event => {
            if (!event.isPrimary || event.button !== 0 || !track.current) return
            event.currentTarget.setPointerCapture(event.pointerId)
            moved.current = false
            drag.current = {
              pointerId: event.pointerId, startX: event.clientX, startY: event.clientY,
              origin: position, bounds: track.current.getBoundingClientRect(),
            }
          }}
          onPointerMove={event => {
            const start = drag.current
            if (!start || event.pointerId !== start.pointerId) return
            const dx = event.clientX - start.startX
            const dy = event.clientY - start.startY
            if (!moved.current && Math.hypot(dx, dy) < 6) return
            moved.current = true
            start.latest = {
              left: Math.max(0, Math.min(1, start.origin.left + dx / Math.max(1, start.bounds.width))),
              top: Math.max(0, Math.min(1, start.origin.top + dy / Math.max(1, start.bounds.height))),
            }
            setPosition(start.latest)
          }}
          onLostPointerCapture={event => {
            const start = drag.current
            if (event.pointerId !== start?.pointerId) return
            drag.current = null
            if (start.latest) saveJSON(KEY.mobilePanePosition, start.latest)
          }}
          onClick={event => {
            if (!event.detail || !moved.current) onOpen()
          }}>
          <span className="relative size-6 bg-inherit">
            <span className="absolute right-0 top-0 size-5 rounded-md border-2 border-current" />
            <span className="absolute bottom-0 left-0 grid size-5 place-items-center rounded-md border-2 border-current bg-inherit text-xs font-semibold leading-none tabular-nums">
              {number}
            </span>
          </span>
          {waiting && <span className="absolute right-0 top-0 size-3 rounded-full border-2 border-gn-bg-base bg-gn-orange" />}
        </button>
      </div>
    </div>
  )
}

export function MobilePaneSwitcher({ picker, floating, panes, selected, paneTask, onSelect, onAdd, onClose }: {
  picker: RefObject<HTMLDialogElement | null>
  floating: boolean
  panes: Pane[]
  selected: number
  paneTask: (pane: Pane) => SplitTask | undefined
  onSelect: (pane: Pane) => void
  onAdd: () => void
  onClose: (pane: Pane) => void
}) {
  const current = panes.findIndex(pane => pane.id === selected)
  const waiting = panes.some(pane => pane.id !== selected && (pane.view?.waiting || paneTask(pane)?.status === 'waiting'))
  return (
    <>
      {floating && <FloatingButton pane={panes[current]} number={current + 1} waiting={waiting}
        onOpen={() => picker.current?.showModal()} />}
      <dialog ref={picker} aria-label="切换实例"
        className="fixed inset-0 m-auto mb-[max(12px,env(safe-area-inset-bottom))] max-h-[calc(100dvh-24px)] w-[min(23rem,94vw)] overflow-y-auto overscroll-contain rounded-2xl border border-gn-prompt-border bg-gn-bg-base p-0 font-ui text-gn-fg shadow-xl backdrop:bg-black/25"
        onClick={event => {
          if (event.target === event.currentTarget) picker.current?.close()
        }}>
        <div className="p-2">
          <div className="flex items-center gap-2 pl-3 text-sm">
            <h2 className="font-semibold">切换实例</h2>
            <span className="text-xs tabular-nums text-gn-muted">{panes.length} / {maxPanes}</span>
            <button type="button" aria-label="收起实例列表" className="ml-auto grid size-11 place-items-center rounded-lg text-gn-muted hover:bg-gn-bg-highlight"
              onClick={() => picker.current?.close()}><X size={18} /></button>
          </div>
          {panes.map((pane, index) => {
            const { id, view, scope } = pane
            const title = paneLabel(view)
            const context = [view?.hostName || view?.hostId, view?.cwd && workspaceGroupLabel(view.cwd, false)].filter(Boolean)
            const active = id === selected
            return (
              <div key={id} className={`flex items-center rounded-xl ${active ? 'bg-gn-bg-visual' : 'hover:bg-gn-bg-highlight'}`}>
                <button type="button" aria-current={active || undefined} className="flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-xl px-3 py-2 text-left text-xs"
                  onClick={() => {
                    picker.current?.close()
                    onSelect(pane)
                  }}>
                  <span className="grid size-6 shrink-0 place-items-center rounded-md border border-gn-prompt-border text-xs font-semibold tabular-nums">{index + 1}</span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-medium">{title}</span>
                    <span className="block truncate text-xs text-gn-fg2">{context.join(' · ')}</span>
                  </span>
                  <PaneTaskStatus task={paneTask(pane)} />
                  {active && <Check size={16} className="shrink-0 text-gn-fg" />}
                </button>
                {scope !== desktopPane && <button type="button" aria-label={`关闭实例 ${index + 1} ${title}`}
                  onClick={() => onClose(pane)} className="grid size-11 shrink-0 place-items-center rounded-lg text-gn-muted hover:text-gn-red">
                  <X size={16} />
                </button>}
              </div>
            )
          })}
          {panes.length < maxPanes && <button type="button" className="mt-1 flex min-h-12 w-full items-center justify-center gap-2 rounded-xl border border-dashed border-gn-prompt-border text-sm hover:bg-gn-bg-highlight"
            onClick={() => {
              picker.current?.close()
              onAdd()
            }}>
            <Plus size={17} />添加实例
          </button>}
        </div>
      </dialog>
    </>
  )
}
