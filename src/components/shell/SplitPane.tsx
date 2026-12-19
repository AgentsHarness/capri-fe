import { useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { X } from 'lucide-react'
import { PaneContext, surfaceFor } from '../../hooks/usePane'
import { chatFor } from '../../store/chat/store'
import { desktopPane, type PaneScope } from '../../store/paneScope'
import { paneSnapshot, type PaneSnapshot, type SplitTask } from '../../store/chat/splitTasks'

export type Pane = {
  id: number
  scope: PaneScope
  view?: PaneSnapshot
}

function PaneReporter({ pane, report }: {
  pane: Pane
  report: (id: number, view: PaneSnapshot) => void
}) {
  const { useChatStore } = chatFor(pane.scope)
  const view = useChatStore(useShallow(paneSnapshot))
  const resume = useRef(pane.scope.target?.resume)
  useEffect(() => {
    report(pane.id, view)
    const target = pane.scope.target
    if (!resume.current || !view.connected || view.loading || target?.hostId !== view.hostId || !target?.sessionId) return
    resume.current = false
    if (target.sessionId !== view.sessionId) void useChatStore.getState().continueSession(target.sessionId, target.cwd ?? '')
    if (surfaceFor(pane.scope).active) surfaceFor(pane.scope).focus()
  }, [pane.id, pane.scope, report, useChatStore, view])
  return null
}

export function ChatPane({ pane, task, active, split, report, onFocus, onClose, onLogout, children }: {
  pane: Pane
  task?: SplitTask
  active: boolean
  split: boolean
  report: (id: number, view: PaneSnapshot) => void
  onFocus: () => void
  onClose?: () => void
  onLogout: () => void
  children: ReactNode
}) {
  const { scope, view } = pane
  const context = useMemo(() => ({ paneScope: scope, compactPane: split }), [scope, split])
  const attach = useCallback((node: HTMLElement | null) => {
    surfaceFor(scope).root = split ? node : null
  }, [scope, split])
  useEffect(() => {
    if (scope === desktopPane) return
    return scope.transport.onHubAuthInvalid(onLogout)
  }, [scope, onLogout])
  useEffect(() => {
    if (scope === desktopPane) return
    return chatFor(scope).useChatStore.getState().init()
  }, [scope])
  const title = view?.sessionId ? view.title || view.sessionId.slice(0, 12) : '新对话'
  const label = !view ? '连接中…' : title
  return (
    <section ref={attach} className={split ? 'gn-pane-surface flex min-h-0 min-w-0 flex-col bg-gn-bg-base outline-none' : 'contents'}
      data-active={split && active || undefined} tabIndex={split ? -1 : undefined}
      onPointerDownCapture={split ? onFocus : undefined} onFocusCapture={split ? onFocus : undefined}>
      {split && <>
        <PaneReporter pane={pane} report={report} />
        <div data-pane-header="" className={`flex h-8 shrink-0 items-center gap-2 border-t-2 px-2 text-xs ${active ? 'border-gn-cyan bg-gn-cyan/5 text-gn-fg' : 'border-transparent bg-gn-bg-dark text-gn-fg2'}`}>
          <button type="button" title={label} className="h-full min-w-0 flex-1 truncate px-1 text-left font-medium"
            onClick={() => surfaceFor(scope).focus()}>
            {label}
          </button>
          {task?.status === 'waiting' && <span className="shrink-0 text-gn-orange">{task.detail ?? '待处理'}</span>}
          {task?.status === 'running' && <span className="shrink-0 text-gn-cyan">{task.detail ?? '运行中'}</span>}
          {task?.status === 'completed' && <span className="shrink-0 text-gn-green">已完成</span>}
          {onClose && <button type="button" title="关闭此分屏" aria-label={`关闭分屏 ${label}`} onClick={onClose}
            className="grid size-6 shrink-0 place-items-center rounded text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg">
            <X size={14} />
          </button>}
        </div>
      </>}
      <PaneContext value={context}>{children}</PaneContext>
    </section>
  )
}
