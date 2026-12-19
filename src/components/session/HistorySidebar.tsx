import { usePane } from '../../hooks/usePane'
import { type Ref, useEffect, useState } from 'react'
import { Plus, SquarePen } from 'lucide-react'
import type { WorkspaceSummary } from '../../api/types'
import { useCodexTheme } from '../../store/theme'
import { SessionHistoryList } from './SessionHistoryList'
import { SessionListHeader } from './SessionListHeader'
import { SessionSearchBox } from './SessionSearchBox'
import { SidebarResizeHandle } from './SidebarResizeHandle'
import {
  clampSidebarWidth,
  loadSidebarWidth,
  saveSidebarWidth,
} from '../../lib/sidebarWidth'

/**
 * Desktop (lg+) history sidebar — persistent, grouped by workspace
 * (cwd). The list itself is the shared {@link SessionHistoryList}, the
 * same one the mobile top-bar history dropdown renders, so both ends
 * stay in sync (分组 / 折叠 / 加载更多 / 重命名 / 删除).
 *
 * Top "new" button lands in the EMPTY state (no session yet) — the
 * empty-state picker lets the user choose a workspace (or just type,
 * which auto-creates with the host default dir).
 *
 * The session search lives behind the header search button (click to
 * expand; runs a server full-text session search via agent
 * `x.ai/session/search`); while a query is active it replaces the grouped
 * list with the flat hit list (see {@link SessionSearchBox}).
 *
 * The list is fetched on mount (and kept fresh by the host's
 * sessions_changed notifications). The aside is always mounted — hidden
 * below lg — so the mount refresh also serves the mobile dropdown.
 */
export function HistorySidebar({ hostRef }: { hostRef?: Ref<HTMLDivElement> }) {
  const { useChatStore, useUiStore } = usePane()
  // A direct connection learns its host ID from hello. A mount request
  // started before hello is discarded by the host-scoped response guard.
  const codex = useCodexTheme()
  const directHost = useChatStore((s) => s.mode === 'local' ? s.hostId : undefined)
  const refreshSessionLists = useChatStore((s) => s.refreshSessionLists)
  const resetToEmpty = useChatStore((s) => s.resetToEmpty)
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed)
  // 宽度只属于这个组件：初值从 localStorage 读，拖动时钳制后写回。
  const [sidebarWidth, setSidebarWidth] = useState(loadSidebarWidth)
  const resizeSidebar = (width: number) => {
    const clamped = clampSidebarWidth(width)
    saveSidebarWidth(clamped)
    setSidebarWidth(clamped)
  }
  // 拖动期间关掉 width 过渡：过渡会让每帧位移都被 200ms 缓动拖后。
  const [resizing, setResizing] = useState(false)
  // 搜索按钮化：默认收起，点头部搜索按钮才挂载搜索框；命中打开后由
  // onRequestClose 收起。列表仅在「展开且查询生效」时让位给命中列表。
  const [filterSlot, setFilterSlot] = useState<HTMLSpanElement | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [searchActive, setSearchActive] = useState(false)
  const [createdSession, setCreatedSession] = useState<WorkspaceSummary>()

  useEffect(() => useChatStore.subscribe((state, previous) => {
    if (state.sessionId === previous.sessionId) return
    const { sessionId, cwd } = state
    if (!state.newSessionPending || !sessionId || !cwd) {
      setCreatedSession(undefined)
      return
    }
    const runtimeId = state.sessions.find(row => row.sessionId === sessionId)?.runtimeId
    setSearchOpen(false)
    setCreatedSession({ sessionId, cwd, runtimeId, updatedAt: new Date().toISOString() })
  }), [useChatStore])

  useEffect(() => {
    void refreshSessionLists()
  }, [refreshSessionLists, directHost])

  const hostSlot = <div ref={hostRef} className="gn-sidebar-host min-w-0 shrink-0 empty:hidden" />

  return (
    <aside
      className={`gn-history relative hidden shrink-0 flex-col overflow-hidden bg-gn-bg-base lg:flex ${
        resizing ? '' : 'transition-[width] duration-200 ease-out'
      }`}
      style={{ width: sidebarCollapsed ? 0 : sidebarWidth }}
    >
      {!sidebarCollapsed && (
        <SidebarResizeHandle
          width={sidebarWidth}
          onResize={resizeSidebar}
          onDragStart={() => setResizing(true)}
          onDragEnd={() => setResizing(false)}
        />
      )}
      {/* No border under the header — the group headers carry their own
          border-b, and removing this line lets the top edge sit flush with
          the borderless WorkspaceBar. py-2 + compact button matches the
          (taller) WorkspaceBar row height so the "会话 new" header lines up. */}
      <div className="gn-history-head flex min-h-[37px] h-[37px] items-center gap-2 border-b border-gn-prompt-border px-3 py-0">
        {codex && <div className="gn-brand">Capri</div>}
        <SessionListHeader
          filterRef={setFilterSlot}
          searchOpen={searchOpen}
          onToggleSearch={() => setSearchOpen((v) => !v)}
        />
        <button
          type="button"
          onClick={() => resetToEmpty()}
          className="gn-new-chat ml-auto flex items-center gap-1 rounded px-2 py-1 text-[12px] leading-none text-gn-cyan hover:bg-gn-bg-highlight hover:text-gn-fg"
          title="新建会话：先进入空状态，选择工作目录后开始"
        >
          {codex ? <><SquarePen size={16} />新对话</> : <><Plus size={12} strokeWidth={2.5} />new</>}
        </button>
        {codex && hostSlot}
      </div>
      {!codex && hostSlot}
      {searchOpen && (
        <SessionSearchBox
          onActive={setSearchActive}
          onRequestClose={() => setSearchOpen(false)}
        />
      )}
      {/* overflow-anchor: none — 列表重排的滚动位置由 SessionHistoryList
          的 useScrollAnchor 按行锚自己补；浏览器原生锚定在这里会挑被移动的
          行做锚点（取消待办时最明显），把 scrollTop 改到用户没要求的位置。 */}
      <div
        className="gn-history-scroll gn-no-scrollbar flex-1 overflow-y-auto"
        style={{ overflowAnchor: 'none' }}
      >
        {searchOpen && searchActive ? null : (
          <SessionHistoryList filterSlot={filterSlot} createdSession={createdSession} />
        )}
      </div>
    </aside>
  )
}
