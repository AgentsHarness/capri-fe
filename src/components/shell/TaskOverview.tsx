import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, CircleCheck, CircleDashed, CircleAlert, Folder, GripVertical, Monitor } from 'lucide-react'
import type { HostInfo } from '../../api/types/sessions'
import { groupSplitTasks, type SplitTask } from '../../store/chat/splitTasks'

const statuses = [
  { status: 'waiting', label: '待处理', Icon: CircleAlert, color: 'text-gn-orange' },
  { status: 'completed', label: '已完成', Icon: CircleCheck, color: 'text-gn-green' },
  { status: 'running', label: '运行中', Icon: CircleDashed, color: 'text-gn-cyan' },
] as const

function DirectoryTasks({ tasks, onOpen }: { tasks: SplitTask[]; onOpen: (task: SplitTask) => void }) {
  return statuses.map(({ status, label, Icon, color }) => tasks.filter(task => task.status === status).map(task => (
    <button type="button" key={task.key} title={task.title} onClick={() => onOpen(task)}
      className="flex w-full items-center gap-2 rounded-md py-1 pr-2 pl-8 text-left hover:bg-gn-bg-highlight focus-visible:bg-gn-bg-highlight">
      <Icon size={14} className={`shrink-0 ${color}`} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] leading-5">{task.title}</span>
        {task.background && <span className="block truncate text-gn-fg2" title={task.background}>{task.background}</span>}
      </span>
      <span className={`shrink-0 ${color}`}>{task.detail ?? label}</span>
    </button>
  )))
}

export function TaskOverview({ tasks, failed, open }: {
  tasks: SplitTask[]
  failed: HostInfo[]
  open: (task: SplitTask) => boolean | undefined
}) {
  const [expanded, setExpanded] = useState(false)
  const [unavailable, setUnavailable] = useState(false)
  const [position, setPosition] = useState<{ left: number; top: number }>()
  const drag = useRef<{ offsetX: number; offsetY: number } | null>(null)
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const onOpen = (task: SplitTask) => {
    const opened = open(task)
    if (opened) setExpanded(false)
    setUnavailable(opened === false)
  }
  const move = (left: number, top: number) => {
    const box = root.current?.getBoundingClientRect()
    if (!box) return
    setPosition({
      left: Math.max(4, Math.min(left, window.innerWidth - box.width - 4)),
      top: Math.max(4, Math.min(top, window.innerHeight - box.height - 4)),
    })
  }
  const floating = !!position
  useLayoutEffect(() => {
    const element = root.current
    if (!element || !floating) return
    const clamp = () => {
      const { left, top } = element.getBoundingClientRect()
      move(left, top)
    }
    const observer = new ResizeObserver(clamp)
    observer.observe(element)
    window.addEventListener('resize', clamp)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', clamp)
    }
  }, [floating])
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
    <div ref={root} style={position} className={`fixed flex max-w-[96vw] flex-col items-center gap-2 ${floating ? '' : 'left-1/2 top-1.5 -translate-x-1/2'}`}>
      <div className="flex h-9 items-center rounded-full border border-gn-prompt-border bg-gn-bg-base pl-1 shadow-md hover:border-gn-prompt-border-active">
        <span className="grid h-8 w-6 shrink-0 cursor-grab touch-none select-none place-items-center text-gn-muted hover:text-gn-fg active:cursor-grabbing"
          title="拖动任务总览，双击归位"
          onDoubleClick={() => setPosition(undefined)}
          onPointerDown={event => {
            const box = root.current?.getBoundingClientRect()
            if (!box || event.button !== 0) return
            event.currentTarget.setPointerCapture(event.pointerId)
            drag.current = { offsetX: event.clientX - box.left, offsetY: event.clientY - box.top }
          }}
          onPointerMove={event => {
            if (drag.current) move(event.clientX - drag.current.offsetX, event.clientY - drag.current.offsetY)
          }}
          onLostPointerCapture={() => { drag.current = null }}>
          <GripVertical size={14} />
        </span>
        <button type="button" ref={trigger} title="任务总览" aria-expanded={expanded}
          onClick={() => {
            setExpanded(!expanded)
            setUnavailable(false)
          }}
          className="flex h-full items-center gap-2 rounded-full pr-3 sm:gap-4">
          <span className="font-medium max-md:sr-only">任务总览</span>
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
        <section aria-label="任务总览" className="max-h-[min(65dvh,32rem)] w-[min(94vw,28rem)] overflow-y-auto overscroll-contain rounded-xl border border-gn-prompt-border bg-gn-bg-base p-1.5 shadow-xl">
          {unavailable && <p role="alert" className="px-3 py-2 text-gn-orange">分屏尚未就绪，请稍后重试</p>}
          {failed.map(host => <p key={host.hostId} className="px-3 py-2 text-gn-orange">{host.hostName} · 任务同步失败，正在重试</p>)}
          {tasks.length === 0 && <p className="px-4 py-6 text-center text-gn-muted">暂无进行中或待查看的会话</p>}
          {groupSplitTasks(tasks).map(host => (
            <div key={host.hostId} className="mb-1.5 last:mb-0">
              <h3 className="flex items-center gap-2 rounded-md bg-gn-bg-highlight px-2 py-1.5 text-[13px] font-semibold">
                <Monitor size={14} className="shrink-0" />
                <span className="truncate" title={host.hostId}>{host.hostName || host.hostId}</span>
              </h3>
              {[...host.directories].map(([cwd, rows]) => (
                <div key={cwd}>
                  <h4 className="flex items-center gap-1.5 py-1 pl-5 pr-2 font-medium text-gn-fg2">
                    <Folder size={13} className="shrink-0" />
                    <span className="truncate text-left" dir="rtl" title={cwd}><bdi>{cwd || '未指定工作目录'}</bdi></span>
                  </h4>
                  <DirectoryTasks tasks={rows} onOpen={onOpen} />
                </div>
              ))}
            </div>
          ))}
        </section>
      )}
    </div>
  )
}
