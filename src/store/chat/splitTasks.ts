import type { HostInfo, SessionInfo } from '../../api/types/sessions'
import { filterRunningEntries, userMessagePreview } from '../../format'
import type { PaneTarget } from '../../lib/splitPane'
import type { ChatState } from './types'
import { turnIsLive } from './turnStatus'

export const maxPanes = 4

export function nextPane(hosts: HostInfo[], occupied: PaneTarget[]): PaneTarget {
  const available = hosts.find(host => host.online && !host.upgradeRequired &&
    !occupied.some(pane => pane.hostId === host.hostId))
  if (available) return { hostId: available.hostId }
  return { hostId: occupied[0]?.hostId, draft: true }
}

const entryTitles = new WeakMap<ChatState['entries'], string[]>()

function runningTitles(entries: ChatState['entries']) {
  const cached = entryTitles.get(entries)
  if (cached) return cached
  const titles = filterRunningEntries(entries).map(task => task.title || '后台任务')
  entryTitles.set(entries, titles)
  return titles
}

export function paneSnapshot(state: ChatState) {
  const request = state.pending.at(0) ?? state.xaiRequests.at(0)
  const title = state.sessionTitle?.trim() || state.sessions.find(row => row.sessionId === state.sessionId)?.title?.trim()
  const prompt = !title && state.sessionId ? state.entries.findLast(entry => entry.kind === 'user') : undefined
  const background = [
    ...state.topTasks.map(task => task.title || '后台任务'),
    ...state.detachedTasks.map(task => task.description || task.monitorDescription || task.command || '后台进程'),
    ...runningTitles(state.entries),
  ].join(' · ')
  return {
    hostId: state.hostId,
    hostName: state.hostName,
    sessionId: state.sessionId,
    title: title || (prompt && userMessagePreview(prompt.text)),
    cwd: state.cwd,
    sessions: state.sessions,
    connected: !!state.runtimeHost && state.runtimeHost === state.hostId && state.conn !== 'offline',
    loading: state.historyLoading || state.historyLoadingMore,
    running: turnIsLive(state),
    background,
    waiting: request?.interactionKind,
    finished: state.awaitingNext,
    failed: state.conn === 'error',
    hasDraft: state.composerDraftLen > 0,
  }
}

export type PaneSnapshot = ReturnType<typeof paneSnapshot>

export function paneLabel(view?: PaneSnapshot) {
  if (!view) return '连接中…'
  return view.sessionId ? view.title || view.sessionId.slice(0, 12) : '新对话'
}

export type HostSessions = {
  hostId: string
  hostName: string
  sessions: SessionInfo[]
  views: PaneSnapshot[]
  notices?: Record<string, number>
}

export type TaskStatus = 'waiting' | 'running' | 'completed'
export type SplitTask = {
  key: string
  hostId: string
  hostName: string
  sessionId: string
  cwd: string
  title: string
  background?: string
  status: TaskStatus
  detail?: string
}

type TaskHost = {
  hostId: string
  hostName: string
  directories: Map<string, SplitTask[]>
}

export function groupSplitTasks(tasks: SplitTask[]): TaskHost[] {
  const hosts = new Map<string, TaskHost>()
  for (const task of tasks) {
    const { hostId, hostName, cwd } = task
    let host = hosts.get(hostId)
    if (!host) {
      host = { hostId, hostName, directories: new Map() }
      hosts.set(hostId, host)
    }
    const rows = host.directories.get(cwd)
    if (rows) rows.push(task)
    else host.directories.set(cwd, [task])
  }
  return [...hosts.values()]
}

const actions: Record<string, string> = {
  permission: '待审批', plan: '确认计划', diff_review: '审阅修改',
  folder_trust: '确认目录', mcp_elicit: 'MCP 请求',
}

function liveStatus(row: SessionInfo, view?: PaneSnapshot): Pick<SplitTask, 'status' | 'detail'> | undefined {
  if (view?.waiting) return { status: 'waiting', detail: actions[view.waiting] ?? '待回复' }
  if (row.status?.awaitingInput || row.status?.state === 'awaiting') return { status: 'waiting' }
  if (view?.failed) return { status: 'waiting', detail: '出错' }
  if (row.status?.busy || row.status?.state === 'active' || (!row.status && view?.running)) return { status: 'running' }
  if (view?.background || (row.bgRunning ?? 0) > 0) return { status: 'running', detail: '后台运行' }
}

export function collectTasks(previous: SplitTask[], hosts: HostSessions[]): SplitTask[] {
  const before = new Map(previous.map(task => [task.key, task]))
  const tasks: SplitTask[] = []
  for (const host of hosts) {
    const rows = new Map<string, SessionInfo | undefined>(host.sessions.map(row => [row.sessionId, row]))
    const currentViews = new Map<string, PaneSnapshot>()
    for (const view of host.views) {
      if (!view.sessionId || currentViews.get(view.sessionId)?.waiting) continue
      currentViews.set(view.sessionId, view)
      const current = view.sessions.find(item => item.sessionId === view.sessionId)
      if (current?.status || !rows.has(view.sessionId)) rows.set(view.sessionId, current)
    }
    for (const [sessionId, listed] of rows) {
      const row = listed ?? { sessionId }
      const view = currentViews.get(sessionId)
      const key = JSON.stringify([host.hostId, sessionId])
      const live = liveStatus(row, view)
      const prior = before.get(key)
      if (!live && !prior && !host.notices?.[sessionId]) continue
      if (!live && prior && prior.status !== 'completed' && !view?.finished && !row.status) {
        if (view?.loading) {
          tasks.push(prior)
          continue
        }
        if (!listed) continue
      }
      tasks.push({
        key, hostId: host.hostId, hostName: host.hostName, sessionId,
        title: view?.title?.trim() || row.title?.trim() || prior?.title || sessionId.slice(0, 12),
        background: view?.background || (row.bgRunning ? `${row.bgRunning} 个后台任务` : undefined),
        cwd: view?.cwd || row.cwd || prior?.cwd || '',
        ...(live ?? { status: 'completed' }),
      })
    }
  }
  return tasks
}

export function desktopTasks(state: ChatState): SplitTask[] {
  if (!state.hostId) return []
  return collectTasks([], [{
    hostId: state.hostId, hostName: state.hostName || state.hostId,
    sessions: state.sessions, views: [paneSnapshot(state)], notices: state.completedNotices,
  }])
}

export function taskPaneIndex(task: SplitTask, panes: PaneTarget[]): number {
  const sameHost = (pane: PaneTarget) => pane.hostId === task.hostId
  const exact = panes.findIndex(pane => sameHost(pane) && pane.sessionId === task.sessionId)
  if (exact >= 0) return exact
  const empty = panes.findIndex(pane => sameHost(pane) && !pane.sessionId)
  return empty >= 0 ? empty : panes.findIndex(sameHost)
}
