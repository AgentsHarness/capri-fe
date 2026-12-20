import { useCallback, useEffect, useMemo, useRef, type ReactNode } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { X } from 'lucide-react'
import { PaneContext, surfaceFor } from '../../hooks/usePane'
import { chatFor } from '../../store/chat/store'
import { desktopPane, type PaneScope } from '../../store/paneScope'
import { paneLabel, paneSnapshot, type PaneSnapshot, type SplitTask } from '../../store/chat/splitTasks'

export type Pane = {
  id: number
  scope: PaneScope
  view?: PaneSnapshot
}

export function PaneTaskStatus({ task }: { task?: SplitTask }) {
  if (task?.status === 'waiting') return <span className="shrink-0 text-gn-orange">{task.detail ?? '待处理'}</span>
  if (task?.status === 'running') return <span className="shrink-0 text-gn-cyan">{task.detail ?? '运行中'}</span>
  if (task?.status === 'completed') return <span className="shrink-0 text-gn-green">已完成</span>
  return null
}

function PaneReporter({ pane, report }: {
  pane: Pane
  report: (id: number, view: PaneSnapshot) => void
}) {
  const { useChatStore } = chatFor(pane.scope)
  const view = useChatStore(useShallow(paneSnapshot))
  const resume = useRef(pane.scope.target?.resume)
  useEffect(() => {
    if (pane.scope === desktopPane || !view.hostId) return
    const state = useChatStore.getState()
    if (state.mode === 'local') void state.refreshSessionLists()
  }, [pane.scope, useChatStore, view.hostId])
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

export function ChatPane({ pane, task, active, split, stacked, report, onFocus, onClose, onLogout, children }: {
  pane: Pane
  task?: SplitTask
  active: boolean
  split: boolean
  stacked: boolean
  report?: (id: number, view: PaneSnapshot) => void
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
  const label = paneLabel(view)
  const hidden = stacked && !active
  const tiled = split && !stacked
  return (
    <section ref={attach} className={split ? 'gn-pane-surface flex min-h-0 min-w-0 flex-col bg-gn-bg-base outline-none' : 'contents'}
      data-stacked={stacked || undefined} inert={hidden} aria-hidden={hidden || undefined}
      data-active={split && active || undefined} tabIndex={split ? -1 : undefined}
      onPointerDownCapture={tiled ? onFocus : undefined} onFocusCapture={tiled ? onFocus : undefined}>
      {report && <PaneReporter pane={pane} report={report} />}
      {tiled && (
        <div data-pane-header="" className={`flex h-8 shrink-0 items-center gap-2 border-t-2 px-2 text-xs ${active ? 'border-gn-cyan bg-gn-cyan/5 text-gn-fg' : 'border-transparent bg-gn-bg-dark text-gn-fg2'}`}>
          <button type="button" title={label} className="h-full min-w-0 flex-1 truncate px-1 text-left font-medium"
            onClick={() => surfaceFor(scope).focus()}>
            {label}
          </button>
          <PaneTaskStatus task={task} />
          {onClose && <button type="button" title="关闭此分屏" aria-label={`关闭分屏 ${label}`} onClick={onClose}
            className="grid size-6 shrink-0 place-items-center rounded text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg">
            <X size={14} />
          </button>}
        </div>
      )}
      <PaneContext value={context}>{children}</PaneContext>
    </section>
  )
}
