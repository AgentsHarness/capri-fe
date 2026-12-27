import { surfaceFor } from '../../hooks/usePane'
import { useMinWidth } from '../../hooks/useMinWidth'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Columns2, Columns3, Columns4, PanelTopClose } from 'lucide-react'
import { createPaneTransport, transport } from '../../api/client'
import type { HostInfo, SessionInfo } from '../../api/types/sessions'
import { chatFor } from '../../store/chat/store'
import { disposePane } from '../../store/chat/disposePane'
import { desktopPane, PaneScope } from '../../store/paneScope'
import { useCodexTheme } from '../../store/theme'
import type { PaneTarget } from '../../lib/splitPane'
import { useChatStore } from '../../store/chat'
import { useFePrefs } from '../../store/historyPins'
import {
  collectTasks, desktopTasks, maxPanes, nextPane, taskPaneIndex,
  type HostSessions, type PaneSnapshot, type SplitTask,
} from '../../store/chat/splitTasks'
import { ChatPane, type Pane } from './SplitPane'
import { MobilePaneSwitcher } from './MobilePaneSwitcher'
import { TaskOverview } from './TaskOverview'

type HostRead = { sessions: SessionInfo[]; failed?: boolean }

function WatchHost({ host, report }: { host: HostInfo; report: (hostId: string, read?: HostRead) => void }) {
  const { hostId, busy, pendingCount } = host
  useEffect(() => () => report(hostId), [hostId, report])
  useEffect(() => {
    const controller = new AbortController()
    let timer: number | undefined
    const load = async () => {
      try {
        const sessions = await transport.listHostSessions(hostId, controller.signal)
        if (!controller.signal.aborted) report(hostId, { sessions })
      } catch {
        if (!controller.signal.aborted) report(hostId, { sessions: [], failed: true })
      }
      if (!controller.signal.aborted) timer = window.setTimeout(load, busy || pendingCount ? 8000 : 30000)
    }
    void load()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [hostId, busy, pendingCount, report])
  return null
}

const primary: Pane = { id: 1, scope: desktopPane }

function newPane(id: number, initial: PaneTarget): Pane {
  return { id, scope: new PaneScope(createPaneTransport(initial.hostId), initial) }
}

function target(pane: Pane): PaneTarget {
  if (pane.view?.hostId) return pane.view
  if (pane.scope.target) return pane.scope.target
  const state = useChatStore.getState()
  return { hostId: state.selectedHostId ?? state.hostId, sessionId: state.sessionId }
}

function canClose(panes: Pane[]) {
  return !panes.some(pane => pane.view?.hasDraft) || window.confirm('有未发送的草稿，确定丢弃并关闭吗？')
}

export function SplitWorkspace({ children, onLogout }: {
  children: (onSplit?: () => void, onSwitchPane?: () => void) => ReactNode
  onLogout: () => void
}) {
  const codexTheme = useCodexTheme()
  const hosts = useChatStore(state => state.hosts)
  const [panes, setPanes] = useState<Pane[]>([primary])
  const split = panes.length > 1
  const desktop = useMinWidth(1024)
  const floating = useFePrefs(state => !!state.fePrefs.mobilePaneSwitcher) && !desktop
  const stacked = split && !desktop
  const tiled = split && desktop
  const picker = useRef<HTMLDialogElement>(null)
  const showPicker = useCallback(() => picker.current?.showModal(), [])
  const [selected, setSelected] = useState(1)
  const nextId = useRef(2)
  const [remote, setRemote] = useState(new Map<string, HostRead>())
  const [tasks, setTasks] = useState<SplitTask[]>([])
  const enter = useCallback(() => {
    const state = useChatStore.getState()
    setPanes([primary, newPane(nextId.current++, nextPane(state.hosts, [target(primary)]))])
    setTasks(desktopTasks(state))
    setSelected(primary.id)
  }, [])
  const menuSwitch = stacked && !floating ? showPicker : undefined
  const chat = useMemo(() => children(split ? undefined : enter, menuSwitch), [children, split, enter, menuSwitch])
  const report = useCallback((hostId: string, read?: HostRead) => {
    setRemote(previous => {
      const next = new Map(previous)
      if (read) next.set(hostId, read)
      else next.delete(hostId)
      return next
    })
  }, [])
  const outside = tiled ? hosts.filter(host => host.online && !host.upgradeRequired &&
    !panes.some(pane => target(pane).hostId === host.hostId)) : []
  const failed = outside.filter(host => remote.get(host.hostId)?.failed)

  useEffect(() => {
    if (!split) return
    const sources = new Map<string, HostSessions>()
    for (const { view } of panes) {
      if (!view?.connected || !view.hostId) continue
      const existing = sources.get(view.hostId)
      if (existing) existing.views.push(view)
      else sources.set(view.hostId, {
        hostId: view.hostId, hostName: view.hostName || view.hostId, sessions: view.sessions, views: [view],
      })
    }
    const loading = new Set<string>()
    for (const host of hosts) {
      if (!host.online || host.upgradeRequired) {
        sources.delete(host.hostId)
        continue
      }
      const read = remote.get(host.hostId)
      if (sources.has(host.hostId)) continue
      if (!read || read.failed) loading.add(host.hostId)
      else {
        sources.set(host.hostId, { ...host, sessions: read.sessions, views: [] })
      }
    }
    if (hosts.length === 0 && sources.size === 0 && useChatStore.getState().mode === 'local') return
    setTasks(previous => [
      ...collectTasks(previous, [...sources.values()]),
      ...previous.filter(task => loading.has(task.hostId)),
    ])
  }, [panes, hosts, remote, split])

  const updatePane = useCallback((id: number, view: PaneSnapshot) => {
    setPanes(current => current.map(pane => pane.id === id ? { ...pane, view } : pane))
  }, [])
  const close = (removed: Pane[]) => {
    if (!canClose(removed)) return
    for (const pane of removed) {
      if (pane.scope === desktopPane) continue
      surfaceFor(pane.scope).root = null
      disposePane(pane.scope, { disconnect: false })
    }
    const kept = panes.filter(pane => !removed.includes(pane))
    setPanes(kept)
    if (kept.length === 1) setTasks([])
    if (!kept.some(pane => pane.id === selected)) setSelected(kept[0].id)
  }
  const resize = (count: number) => {
    if (count === panes.length || count > maxPanes) return
    if (count < panes.length) return close(panes.slice(count))
    const next = [...panes]
    while (next.length < count) next.push(newPane(nextId.current++, nextPane(hosts, next.map(target))))
    setPanes(next)
    if (!desktop) setSelected(next[count - 1].id)
  }
  const acknowledge = (task?: SplitTask) => {
    if (task?.status !== 'completed') return
    setTasks(previous => previous.filter(item => item.key !== task.key))
    for (const pane of panes) {
      const state = chatFor(pane.scope).useChatStore.getState()
      if (state.hostId === task.hostId) state.clearCompletedNotice(task.sessionId)
    }
  }
  const open = (task: SplitTask) => {
    const index = taskPaneIndex(task, panes.map(target))
    const current = panes[index]
    const hasDraft = current?.view?.hasDraft && current.view.sessionId !== task.sessionId
    if (!current || hasDraft) {
      const replace = panes.length === maxPanes
        ? panes.find(pane => pane.id === selected && pane.scope !== desktopPane) ?? panes.at(-1)
        : undefined
      if (replace && !canClose([replace])) return
      if (replace && replace.scope !== desktopPane) {
        surfaceFor(replace.scope).root = null
        disposePane(replace.scope, { disconnect: false })
      }
      const { hostId, sessionId, cwd } = task
      const added = newPane(nextId.current++, { hostId, sessionId, cwd, resume: true })
      setPanes(replace ? panes.map(pane => pane === replace ? added : pane) : [...panes, added])
      setSelected(added.id)
    } else {
      const state = chatFor(current.scope).useChatStore.getState()
      if (state.hostId !== task.hostId || state.runtimeHost !== task.hostId) return false
      if (state.sessionId !== task.sessionId) {
        if (state.historyLoading || state.historyLoadingMore || state.newSessionPending) return false
        void state.continueSession(task.sessionId, task.cwd)
      }
      surfaceFor(current.scope).focus()
      setSelected(current.id)
    }
    acknowledge(task)
    return true
  }
  const paneTask = (pane: Pane) => tasks.find(item => item.hostId === pane.view?.hostId && item.sessionId === pane.view.sessionId)
  return (
    <div className={split ? 'flex h-[100dvh] min-h-0 flex-col bg-gn-bg-dark font-ui text-gn-fg' : 'contents'}>
      {outside.map(host => <WatchHost key={host.hostId} host={host} report={report} />)}
      {tiled && <div className="relative z-30 flex h-12 shrink-0 items-center justify-between border-b border-gn-prompt-border px-3 text-xs">
        <div role="group" aria-label="分屏布局"
          className={codexTheme
            ? 'flex gap-0.5 rounded-lg border border-gn-prompt-border bg-gn-bg-base p-0.5'
            : 'flex gap-1 font-mono'}
        >
          {[Columns2, Columns3, Columns4].map((Icon, index) => (
            <button key={index} type="button" onClick={() => resize(index + 2)} aria-pressed={panes.length === index + 2}
              title={`${index + 2} 屏`} aria-label={`${index + 2} 屏`}
              className={`flex h-7 items-center gap-1 px-2.5 ${
                codexTheme
                  ? 'rounded-md text-gn-fg2 hover:bg-gn-bg-highlight aria-pressed:bg-gn-bg-visual aria-pressed:text-gn-fg'
                  : 'rounded-[3px] border border-transparent text-gn-fg2 hover:bg-gn-bg-highlight aria-pressed:border-gn-cyan/60 aria-pressed:bg-gn-bg-base aria-pressed:text-gn-cyan'
              }`}>
              <Icon size={15} /><span className="hidden sm:inline">{index + 2}</span>
            </button>
          ))}
        </div>
        <TaskOverview tasks={tasks} failed={failed} open={open} />
        <button type="button" title="退出分屏" aria-label="退出分屏" onClick={() => close(panes.slice(1))}
          className={`flex h-8 items-center gap-1.5 justify-self-end px-2 ${
            codexTheme
              ? 'rounded-lg text-gn-fg2 hover:bg-gn-bg-highlight hover:text-gn-fg'
              : 'rounded-md font-mono text-gn-muted hover:bg-gn-bg-code hover:text-gn-fg'
          }`}>
          <PanelTopClose size={16} aria-hidden />{codexTheme && <span className="hidden sm:inline">退出分屏</span>}
        </button>
      </div>}
      <div key="grid" className={tiled ? 'gn-split-grid grid min-h-0 flex-1 gap-px overflow-hidden bg-gn-prompt-border' : 'contents'} data-count={panes.length}>
        {panes.map(pane => (
          <ChatPane key={pane.id} split={split} stacked={stacked} pane={pane} active={selected === pane.id}
            task={paneTask(pane)} report={split || floating ? updatePane : undefined} onFocus={() => setSelected(pane.id)}
            onClose={pane.scope === desktopPane ? undefined : () => close([pane])} onLogout={onLogout}>
            {chat}
          </ChatPane>
        ))}
      </div>
      {(stacked || floating) && <MobilePaneSwitcher picker={picker} floating={floating}
        panes={panes} selected={selected} paneTask={paneTask}
        onSelect={pane => {
          setSelected(pane.id)
          acknowledge(paneTask(pane))
        }}
        onAdd={() => resize(panes.length + 1)} onClose={pane => close([pane])} />}
    </div>
  )
}
