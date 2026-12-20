import { createContext, useContext, useEffect, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react'
import { Check, ChevronDown, ChevronUp, CircleAlert, LoaderCircle, MessageCircleQuestion, Pin, ShieldQuestion } from 'lucide-react'
import type { HostInfo, HostSession } from '../../api/types/sessions'
import { usePane } from '../../hooks/usePane'
import { hostTime } from '../../lib/hostState'
import { sanitizeTitle, workspaceGroupLabel } from '../../store/historyGroups'
import { useFePrefs, usePins } from '../../store/historyPins'
import { useHistoryView } from '../../store/historyView'

const actionNames = new Map([
  ['agent_thought_chunk', '思考中'], ['thought', '思考中'], ['user_message_chunk', '已开始'],
  ['agent_message_chunk', '正在回复'], ['chunk', '正在回复'], ['retry_state', '重试中'],
  ['tool_call', '调用工具'], ['tool_call_update', '工具更新'],
])

const statuses = {
  approval: { rank: 0, label: '待审批', icon: ShieldQuestion, color: 'text-gn-orange' },
  question: { rank: 0, label: '待回答', icon: MessageCircleQuestion, color: 'text-gn-orange' },
  failed: { rank: 1, label: '执行失败', icon: CircleAlert, color: 'text-gn-red' },
  running: { rank: 2, label: '执行中', icon: LoaderCircle, color: 'text-gn-cyan' },
  compacting: { rank: 2, label: '压缩中', icon: LoaderCircle, color: 'text-gn-cyan' },
  finished: { rank: 3, label: '已结束', icon: Check, color: 'text-gn-muted' },
}

type Overviews = Map<string, { rows?: HostSession[]; stale: boolean }>
const HostOverviews = createContext<Overviews>(new Map())

/** 概览属于当前登录的 Hub 账号，所有分屏共用，切换面板开关不影响订阅。 */
export function HostOverviewProvider({ children }: { children: ReactNode }) {
  const { useChatStore } = usePane()
  const hosts = useChatStore(state => state.hosts)
  const enabled = useChatStore(state => state.mode === 'hub' && !state.guestIdentity)
  const [overviews, setOverviews] = useState<Overviews>(() => new Map())
  const [visible, setVisible] = useState(!document.hidden)

  useEffect(() => {
    const update = () => setVisible(!document.hidden)
    document.addEventListener('visibilitychange', update)
    return () => document.removeEventListener('visibilitychange', update)
  }, [])

  return (
    <HostOverviews value={overviews}>
      {enabled && hosts.map(host => host.online && !host.upgradeRequired && (
        <WatchHostOverview key={host.hostId} host={host} visible={visible} update={setOverviews} />
      ))}
      {children}
    </HostOverviews>
  )
}

function WatchHostOverview({ host, visible, update }: {
  host: HostInfo
  visible: boolean
  update: Dispatch<SetStateAction<Overviews>>
}) {
  const { transport } = usePane()
  const { hostId, busy, pendingCount, ready, booting } = host
  // 只有移出在线列表时才丢弃快照。状态变化和页面回到前台时原地刷新。
  useEffect(() => () => {
    update(previous => {
      const next = new Map(previous)
      next.delete(hostId)
      return next
    })
  }, [hostId, update])

  useEffect(() => {
    if (!visible) return
    const controller = new AbortController()
    async function refresh() {
      try {
        const rows = await transport.hostOverview(hostId, controller.signal)
        if (controller.signal.aborted) return
        update(previous => new Map(previous).set(hostId, { rows, stale: false }))
      } catch {
        if (controller.signal.aborted) return
        update(previous => new Map(previous).set(hostId, { rows: previous.get(hostId)?.rows, stale: true }))
      }
      timer = window.setTimeout(refresh, 5000)
    }
    let timer = window.setTimeout(refresh, 0)
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [hostId, busy, pendingCount, ready, booting, visible, transport, update])
  return null
}

export function HostSessions({ host, close }: { host: HostInfo; close: () => void }) {
  const { useChatStore } = usePane()
  const { hostId } = host
  const { rows, stale } = useContext(HostOverviews).get(hostId) ?? {}
  const [expanded, setExpanded] = useState(false)
  const filter = useHistoryView(state => state.agentFilters.get(hostId))
  const pins = usePins(state => state.pinnedSessions)
  const todos = usePins(state => state.todos)
  const fullPath = useFePrefs(state => state.fePrefs.workspaceFullPath)
  const active = useChatStore(state => state.selectedHostId === hostId ? state.sessionId : undefined)
  const guest = useChatStore(state => !!state.guestIdentity)

  if (guest) return null
  if (!rows) return <div className="px-6 py-1 text-[11px] text-gn-muted">{stale ? '会话状态待确认' : '正在读取会话…'}</div>
  const priority = (row: HostSession) => statuses[row.state].rank * 4 -
    (pins.has(row.sessionId) ? 2 : 0) - (todos[row.sessionId] === 'todo' ? 1 : 0)
  const selected = rows.filter(row => !filter || row.runtimeId === filter || row.pending)
    .sort((left, right) => priority(left) - priority(right) || right.at - left.at)
  const limit = Math.max(3, selected.filter(row => row.pending).length)
  const visible = expanded ? selected : selected.slice(0, limit)
  return (
    <div className="ml-3 border-l border-gn-prompt-border pl-1 lg:mt-1 lg:ml-0 lg:border-l-0 lg:pl-0">
      {stale && <div className="px-2 py-1 text-[11px] text-gn-yellow">上次记录 · 状态待确认</div>}
      {visible.map(row => {
        const status = statuses[row.state]
        const title = sanitizeTitle(row.title) || row.sessionId.slice(0, 12)
        return (
          <button key={JSON.stringify([hostId, row.runtimeId, row.sessionId])}
            type="button" aria-current={active === row.sessionId ? 'true' : undefined}
            className="block w-full rounded px-2 py-1.5 text-left hover:bg-gn-bg-highlight focus-visible:bg-gn-bg-highlight"
            title={`${host.hostName} · ${row.cwd} · ${row.agent}\n${title}`}
            onClick={() => {
              close()
              void useChatStore.getState().switchHost(hostId, row)
            }}>
            <span className="flex items-center gap-1.5 text-xs">
              <status.icon size={13} className={`shrink-0 ${status.color}`} aria-hidden />
              <span className={`min-w-0 flex-1 truncate ${active === row.sessionId ? 'text-gn-cyan' : 'text-gn-fg'}`}>{title}</span>
              {pins.has(row.sessionId) && <Pin size={11} className="text-gn-muted" aria-label="置顶" />}
              {todos[row.sessionId] === 'todo' && <span className="shrink-0 text-[10px] text-gn-yellow">待办</span>}
              <span className="shrink-0 text-[10px] tabular-nums text-gn-muted">{hostTime(row.at)}</span>
            </span>
            <span className="mt-0.5 flex items-center gap-1.5 pl-[19px] text-[11px] text-gn-muted">
              <span className={`shrink-0 ${status.color}`}>{status.label}{(row.pending ?? 0) > 1 && ` ×${row.pending}`}</span>
              {row.action && actionNames.has(row.action) && <span className="shrink-0">{actionNames.get(row.action)}</span>}
              <span className="truncate">{row.agent || row.runtimeId} · {workspaceGroupLabel(row.cwd, fullPath)}</span>
            </span>
          </button>
        )
      })}
      {selected.length > limit && (
        <button type="button" className="flex min-h-8 items-center gap-1 px-2 text-[11px] text-gn-muted hover:text-gn-fg"
          onClick={() => setExpanded(!expanded)}>
          {expanded ? <ChevronUp size={12} /> : <ChevronDown size={12} />}
          {expanded ? '收起' : `再看 ${selected.length - limit} 个会话`}
        </button>
      )}
    </div>
  )
}
