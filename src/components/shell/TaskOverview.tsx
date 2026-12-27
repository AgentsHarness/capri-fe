import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, CircleCheck, CircleDashed, CircleAlert, Folder, GripVertical, Monitor } from 'lucide-react'
import type { HostInfo } from '../../api/types/sessions'
import { groupSplitTasks, type SplitTask } from '../../store/chat/splitTasks'
import { useCodexTheme } from '../../store/theme'

const DRAG_THRESHOLD_PX = 3

const statuses = [
  { status: 'waiting', label: '待处理', Icon: CircleAlert, color: 'text-gn-orange' },
  { status: 'completed', label: '已完成', Icon: CircleCheck, color: 'text-gn-green' },
  { status: 'running', label: '运行中', Icon: CircleDashed, color: 'text-gn-cyan' },
] as const

function DirectoryTasks({ tasks, onOpen, codexTheme }: {
  tasks: SplitTask[]
  onOpen: (task: SplitTask) => void
  codexTheme: boolean
}) {
  return statuses.map(({ status, label, Icon, color }) => tasks.filter(task => task.status === status).map(task => (
    <button type="button" key={task.key} title={task.title} onClick={() => onOpen(task)}
      className={`flex w-full items-center gap-2 py-1 pr-2 text-left ${
        codexTheme
          ? 'rounded-md pl-8 hover:bg-gn-bg-highlight focus-visible:bg-gn-bg-highlight'
          : 'min-h-8 rounded-[3px] pl-7 font-mono hover:bg-gn-bg-code focus-visible:bg-gn-bg-code'
      }`}>
      <Icon size={14} className={`shrink-0 ${color}`} />
      <span className="min-w-0 flex-1">
        <span className={`block truncate leading-5 ${codexTheme ? 'text-[13px]' : 'text-[12px]'}`}>{task.title}</span>
        {task.background && <span className={`block truncate ${codexTheme ? 'text-gn-fg2' : 'text-[11px] text-gn-fg2'}`} title={task.background}>{task.background}</span>}
      </span>
      <span className={`shrink-0 ${color} ${codexTheme ? '' : 'text-[11px]'}`}>{task.detail ?? label}</span>
    </button>
  )))
}

export function TaskOverview({ tasks, failed, open }: {
  tasks: SplitTask[]
  failed: HostInfo[]
  open: (task: SplitTask) => boolean | undefined
}) {
  const codexTheme = useCodexTheme()
  const [expanded, setExpanded] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const [position, setPosition] = useState<{ left: number; top: number }>()
  const drag = useRef<{
    pointerId: number
    startX: number
    startY: number
    offsetX: number
    offsetY: number
    moved: boolean
  } | null>(null)
  const cleanupDragRef = useRef<(() => void) | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const onOpen = (task: SplitTask) => {
    const opened = open(task)
    if (opened) setExpanded(false)
    setUnavailable(opened === false)
  }
  const move = useCallback((left: number, top: number) => {
    const box = root.current?.getBoundingClientRect()
    if (!box) return
    const maxLeft = Math.max(4, window.innerWidth - box.width - 4)
    const maxTop = Math.max(4, window.innerHeight - box.height - 4)
    const nextLeft = Math.max(4, Math.min(left, maxLeft))
    const nextTop = Math.max(4, Math.min(top, maxTop))
    setPosition((prev) =>
      prev && prev.left === nextLeft && prev.top === nextTop
        ? prev
        : { left: nextLeft, top: nextTop },
    )
  }, [])
  const stopDrag = useCallback(() => {
    drag.current = null
    cleanupDragRef.current?.()
    cleanupDragRef.current = null
  }, [])
  useEffect(() => stopDrag, [stopDrag])
  const floating = !!position
  useLayoutEffect(() => {
    const element = root.current
    if (!element || !floating) return
    let frame: number | null = null
    const clamp = () => {
      const { left, top } = element.getBoundingClientRect()
      move(left, top)
    }
    const scheduleClamp = () => {
      if (frame != null) return
      if (typeof requestAnimationFrame === 'undefined') {
        clamp()
        return
      }
      frame = requestAnimationFrame(() => {
        frame = null
        clamp()
      })
    }
    const observer =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleClamp) : null
    observer?.observe(element)
    window.addEventListener('resize', scheduleClamp)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', scheduleClamp)
      if (frame != null && typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(frame)
      }
    }
  }, [floating, move])
  useEffect(() => {
    if (!expanded) return
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setExpanded(false)
        trigger.current?.focus()
      }
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [expanded])
  return (
    <div ref={root} style={position} className={`fixed z-30 flex max-w-[96vw] flex-col items-center gap-2 ${floating ? '' : 'left-1/2 top-1.5 -translate-x-1/2'}`}>
      <div className={`flex h-9 items-center border border-gn-prompt-border bg-gn-bg-base pl-1 hover:border-gn-prompt-border-active ${
        codexTheme ? 'rounded-full shadow-md' : 'rounded font-mono'
      }`}>
        <span className="grid h-8 w-6 shrink-0 cursor-grab touch-none select-none place-items-center text-gn-muted hover:text-gn-fg active:cursor-grabbing"
          title="拖动任务总览，双击归位"
          draggable={false}
          onDragStart={event => event.preventDefault()}
          onDoubleClick={() => {
            stopDrag()
            setPosition(undefined)
          }}
          onPointerDown={event => {
            const box = root.current?.getBoundingClientRect()
            if (!box || event.button !== 0) return
            event.preventDefault()
            stopDrag()
            const state = {
              pointerId: event.pointerId,
              startX: event.clientX,
              startY: event.clientY,
              offsetX: event.clientX - box.left,
              offsetY: event.clientY - box.top,
              moved: false,
            }
            drag.current = state
            const onMove = (ev: PointerEvent) => {
              const cur = drag.current
              if (!cur || ev.pointerId !== cur.pointerId) return
              if (!cur.moved && Math.hypot(ev.clientX - cur.startX, ev.clientY - cur.startY) < DRAG_THRESHOLD_PX) return
              cur.moved = true
              move(ev.clientX - cur.offsetX, ev.clientY - cur.offsetY)
            }
            const onEnd = (ev: PointerEvent) => {
              if (drag.current?.pointerId === ev.pointerId) stopDrag()
            }
            window.addEventListener('pointermove', onMove)
            window.addEventListener('pointerup', onEnd)
            window.addEventListener('pointercancel', onEnd)
            cleanupDragRef.current = () => {
              window.removeEventListener('pointermove', onMove)
              window.removeEventListener('pointerup', onEnd)
              window.removeEventListener('pointercancel', onEnd)
            }
            try {
              event.currentTarget.setPointerCapture?.(event.pointerId)
            } catch {
              // 合成指针事件或无 capture 环境下继续走 window 监听。
            }
          }}
          onLostPointerCapture={event => {
            if (drag.current?.pointerId === event.pointerId) stopDrag()
          }}>
          <GripVertical size={14} className="pointer-events-none" aria-hidden />
        </span>
        <button type="button" ref={trigger} title="任务总览" aria-expanded={expanded}
          onClick={() => {
            setExpanded(!expanded)
            setUnavailable(false)
          }}
          className={`flex h-full items-center gap-2 pr-3 sm:gap-4 ${codexTheme ? 'rounded-full' : ''}`}>
          <span className="font-medium max-md:sr-only">任务总览</span>
          {!codexTheme && <span aria-hidden className="h-3 w-px bg-gn-prompt-border max-md:hidden" />}
          {statuses.map(({ status, label, Icon, color }) => {
            const count = tasks.filter(task => task.status === status).length
            return (
              <span key={status} className={`flex items-center gap-1 tabular-nums ${count ? color : 'text-gn-muted'}`}>
                <Icon size={14} />
                <span className="max-sm:sr-only">{label}</span>
                <b className="font-semibold">{count}</b>
              </span>
            )
          })}
          {failed.length > 0 && <span className="text-gn-orange">{failed.length} 台未同步</span>}
          <ChevronDown size={14} className={expanded ? 'rotate-180' : 'text-gn-muted'} />
        </button>
      </div>
      {expanded && (
        <section aria-label="任务总览"
          className={`max-h-[min(65dvh,32rem)] w-[min(94vw,28rem)] overflow-y-auto overscroll-contain border border-gn-prompt-border bg-gn-bg-base p-1.5 ${
            codexTheme ? 'rounded-xl shadow-xl' : 'rounded font-mono'
          }`}
        >
          {!codexTheme && (
            <div className="mb-1 flex items-center justify-between border-b border-gn-prompt-border px-2 pb-2 pt-1 text-[11px] text-gn-muted">
              <span>活动任务</span>
              <span className="tabular-nums">{tasks.length}</span>
            </div>
          )}
          {unavailable && <p role="alert" className="px-3 py-2 text-gn-orange">分屏尚未就绪，请稍后重试</p>}
          {failed.map(host => <p key={host.hostId} className="px-3 py-2 text-gn-orange">{host.hostName} · 任务同步失败，正在重试</p>)}
          {tasks.length === 0 && <p className="px-4 py-6 text-center text-gn-muted">暂无进行中或待查看的会话</p>}
          {groupSplitTasks(tasks).map(host => (
            <div key={host.hostId} className="mb-1.5 last:mb-0">
              <h3 className={codexTheme
                ? 'flex items-center gap-2 rounded-md bg-gn-bg-highlight px-2 py-1.5 text-[13px] font-semibold'
                : 'flex items-center gap-2 px-2 pb-1 pt-1.5 text-[11px] font-medium text-gn-muted'
              }>
                <Monitor size={14} className="shrink-0" />
                <span className="truncate" title={host.hostId}>{host.hostName || host.hostId}</span>
                {!codexTheme && <span aria-hidden className="h-px min-w-3 flex-1 bg-gn-prompt-border" />}
              </h3>
              {[...host.directories].map(([cwd, rows]) => (
                <div key={cwd}>
                  <h4 className={`flex items-center gap-1.5 py-1 pr-2 text-gn-fg2 ${
                    codexTheme ? 'pl-5 font-medium' : 'pl-3 text-[11px] font-normal'
                  }`}>
                    <Folder size={13} className="shrink-0" />
                    <span className="truncate text-left" dir="rtl" title={cwd}><bdi>{cwd || '未指定工作目录'}</bdi></span>
                  </h4>
                  <DirectoryTasks tasks={rows} onOpen={onOpen} codexTheme={codexTheme} />
                </div>
              ))}
            </div>
          ))}
        </section>
      )}
    </div>
  )
}
