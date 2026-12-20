import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { Check, Columns2, Plus, X } from 'lucide-react'
import { KEY } from '../../lib/keys'
import { loadJSON, saveJSON } from '../../lib/storage'
import { maxPanes, paneLabel, type SplitTask } from '../../store/chat/splitTasks'
import { workspaceGroupLabel } from '../../store/historyGroups'
import { desktopPane } from '../../store/paneScope'
import { useCodexTheme } from '../../store/theme'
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

function FloatingButton({ pane, number, waiting, onOpen, codexTheme }: {
  pane: Pane
  number: number
  waiting: boolean
  onOpen: () => void
  codexTheme: boolean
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
          className={`pointer-events-auto absolute grid size-12 touch-none select-none place-items-center border border-gn-prompt-border bg-gn-bg-base text-gn-fg active:bg-gn-bg-highlight ${
            codexTheme ? 'rounded-full font-ui shadow-lg' : 'rounded font-mono'
          }`}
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
            <span className={`absolute right-0 top-0 size-5 border-2 border-current ${
              codexTheme ? 'rounded-md' : ''
            }`} />
            <span className={`absolute bottom-0 left-0 grid size-5 place-items-center border-2 border-current bg-inherit text-xs font-semibold leading-none tabular-nums ${
              codexTheme ? 'rounded-md' : ''
            }`}>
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
  const codexTheme = useCodexTheme()
  const current = panes.findIndex(pane => pane.id === selected)
  const waiting = panes.some(pane => pane.id !== selected && (pane.view?.waiting || paneTask(pane)?.status === 'waiting'))
  return (
    <>
      {floating && <FloatingButton pane={panes[current]} number={current + 1} waiting={waiting} codexTheme={codexTheme}
        onOpen={() => picker.current?.showModal()} />}
      <dialog ref={picker} aria-label="切换实例"
        className={`fixed inset-0 m-auto mb-[max(12px,env(safe-area-inset-bottom))] max-h-[calc(100dvh-24px)] w-[min(23rem,94vw)] overflow-y-auto overscroll-contain border border-gn-prompt-border bg-gn-bg-base p-0 text-gn-fg ${
          codexTheme ? 'rounded-2xl font-ui shadow-xl backdrop:bg-black/25' : 'rounded font-mono backdrop:bg-black/16'
        }`}
        onClick={event => {
          if (event.target === event.currentTarget) picker.current?.close()
        }}>
        <div className={codexTheme ? 'p-2' : ''}>
          <div className={`flex items-center gap-2 text-sm ${
            codexTheme ? 'pl-3' : 'gn-modal-header'
          }`}>
            {!codexTheme && <Columns2 size={16} className="text-gn-blue" aria-hidden />}
            <h2 className="font-semibold">切换实例</h2>
            <span className={`text-xs tabular-nums text-gn-muted ${codexTheme ? '' : 'rounded-[3px] bg-gn-bg-code px-1.5 py-0.5'}`}>
              {panes.length} / {maxPanes}
            </span>
            <button type="button" aria-label="收起实例列表" className={`ml-auto grid size-11 place-items-center text-gn-muted hover:bg-gn-bg-highlight ${
              codexTheme ? 'rounded-lg' : 'rounded-[4px] hover:bg-gn-bg-code hover:text-gn-fg'
            }`}
              onClick={() => picker.current?.close()}><X size={18} /></button>
          </div>
          <div className={codexTheme ? '' : 'p-1.5'}>
            {panes.map((pane, index) => {
              const { id, view, scope } = pane
              const title = paneLabel(view)
              const context = [view?.hostName || view?.hostId, view?.cwd && workspaceGroupLabel(view.cwd, false)].filter(Boolean)
              const active = id === selected
              return (
                <div key={id} className={`flex items-center ${
                  codexTheme
                    ? `rounded-xl ${active ? 'bg-gn-bg-visual' : 'hover:bg-gn-bg-highlight'}`
                    : `mb-0.5 rounded-[4px] last:mb-0 ${
                      active
                        ? 'bg-gn-bg-code ring-1 ring-inset ring-gn-prompt-border'
                        : 'hover:bg-gn-bg-code/60'
                    }`
                }`}>
                  <button type="button" aria-current={active || undefined} className={`flex min-h-14 min-w-0 flex-1 items-center gap-3 px-3 py-2 text-left text-xs ${
                    codexTheme ? 'rounded-xl' : 'rounded-[4px]'
                  }`}
                    onClick={() => {
                      picker.current?.close()
                      onSelect(pane)
                    }}>
                    <span className={`grid size-6 shrink-0 place-items-center border text-xs font-semibold tabular-nums ${
                      codexTheme
                        ? 'rounded-md border-gn-prompt-border'
                        : `rounded-[3px] ${active ? 'border-gn-prompt-border-active bg-gn-bg-base text-gn-fg' : 'border-gn-prompt-border text-gn-muted'}`
                    }`}>{index + 1}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium">{title}</span>
                      <span className={`block truncate text-xs ${codexTheme ? 'text-gn-fg2' : 'text-gn-muted'}`}>{context.join(' · ')}</span>
                    </span>
                    <PaneTaskStatus task={paneTask(pane)} />
                    {active && <Check size={16} className={`shrink-0 ${codexTheme ? 'text-gn-fg' : 'text-gn-cyan'}`} />}
                  </button>
                  {scope !== desktopPane && <button type="button" aria-label={`关闭实例 ${index + 1} ${title}`}
                    onClick={() => onClose(pane)} className={`grid size-11 shrink-0 place-items-center text-gn-muted hover:text-gn-red ${
                      codexTheme ? 'rounded-lg' : 'rounded-[4px] hover:bg-gn-bg-code'
                    }`}>
                    <X size={16} />
                  </button>}
                </div>
              )
            })}
            {panes.length < maxPanes && <button type="button" className={`mt-1 flex min-h-12 w-full items-center justify-center gap-2 ${
              codexTheme
                ? 'rounded-xl border border-dashed border-gn-prompt-border text-sm hover:bg-gn-bg-highlight'
                : 'rounded-[4px] border border-dashed border-gn-prompt-border bg-transparent font-mono text-gn-fg2 hover:bg-gn-bg-code hover:text-gn-fg'
            }`}
              onClick={() => {
                picker.current?.close()
                onAdd()
              }}>
              <Plus size={17} />添加实例
            </button>}
          </div>
        </div>
      </dialog>
    </>
  )
}
