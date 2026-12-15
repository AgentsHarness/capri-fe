import { type RefObject, useState } from 'react'
import { ChevronDown, ChevronRight, MoreVertical, Pin } from 'lucide-react'
import { useChatStore } from '../../store/chat'
import { sessionGroupKey, sessionRuntimeId } from '../../store/historyGroups'
import { usePins } from '../../store/historyPins'
import type { SessionRow } from '../../store/chat/sessionRows'
import { SessionStateIcon } from './SessionStateIcon'
import { SessionRowView } from './SessionRowView'
import { LOAD_MORE_STEP, MENU_W, type ListSection } from './sessionListShared'

type MenuAnchor = { x: number; y: number; flipY: number }

type SessionSectionProps = {
  g: ListSection
  isCollapsed: boolean
  defaultShown: number
  shown: number
  renamingId: string | null
  renameText: string
  setRenameText: (text: string) => void
  renameInputRef: RefObject<HTMLInputElement | null>
  commitRename: (s: SessionRow) => void
  cancelRename: () => void
  onToggleGroup: (key: string) => void
  onExpandMore: (key: string) => void
  onCollapseMore: (key: string) => void
  onOpenMenu: (
    target: { kind: 'row'; row: SessionRow } | { kind: 'group'; cwd: string },
    anchor: MenuAnchor,
  ) => void
}

/** 一个列表分区：sticky 组头 + 可见行 + 「收起 / 显示更多」。 */
export function SessionSection({
  g,
  isCollapsed,
  defaultShown,
  shown,
  renamingId,
  renameText,
  setRenameText,
  renameInputRef,
  commitRename,
  cancelRename,
  onToggleGroup,
  onExpandMore,
  onCollapseMore,
  onOpenMenu,
}: SessionSectionProps) {
  const sessionId = useChatStore((st) => st.sessionId)
  const pinnedWorkspaces = usePins((st) => st.pinnedWorkspaces)
  // agent 目录（id → 展示名）：二级分类的标题优先用它，未列出的 runtime
  // 按 id 首字母大写兑底（旧 host 不报 catalog 时也能读）。
  const runtimes = useChatStore((st) => st.runtimes)
  /** 本组当前选中的 agent（'all' = 全部）；随组件挂载存续。 */
  const [agentPicked, setAgentPicked] = useState<string>('all')
        const isWorkspace = g.kind === 'workspace'
        /**
         * 文件夹组内的 agent 切换（横向按钮，不做成列表）。
         *
         * 同一个 cwd 下可能有多个 runtime（grok / pi / codex…）的会话。
         * 组内只有一种 agent 时不画切换条（纯噪音）；两种以上才出现
         * 「全部 / 各 agent」按钮，点哪个就只列哪个的会话——顺序（置顶 ›
         * 待处理 › 排序锚）在过滤后的子集里保持原样。
         * 只有 workspace 形态有这个条；标记视角（思考中/置顶/待办）本就
         * 跨目录，不拆。
         */
        const agentTotals = new Map<string, number>()
        const agentOrder: string[] = []
        for (const s of g.sessions) {
          const id = sessionRuntimeId(s, runtimes)
          if (!agentTotals.has(id)) agentOrder.push(id)
          agentTotals.set(id, (agentTotals.get(id) ?? 0) + 1)
        }
        const showAgentSwitch = isWorkspace && agentOrder.length > 1
        const agentLabel = (id: string): string => {
          const name = runtimes?.find((r) => r.id === id)?.name?.trim()
          if (name) return name
          return id ? id.charAt(0).toUpperCase() + id.slice(1) : '待确认'
        }
        const agents = agentOrder.map((id) => ({
          id,
          label: agentLabel(id),
          total: agentTotals.get(id) ?? 0,
        }))
        // 过滤目标按当前组内成员校验：分组数据刷新后某 agent 消失时回落到
        // 「全部」，不会显示一个空列表。
        const agentFilter =
          agentPicked !== 'all' && agentTotals.has(agentPicked) ? agentPicked : 'all'
        const filteredSessions =
          agentFilter === 'all'
            ? g.sessions
            : g.sessions.filter((s) => sessionRuntimeId(s, runtimes) === agentFilter)
        const rows = filteredSessions.slice(0, shown)
        // 钉住形态下在跑的会话不会自己浮上来，组头带一个在跑数量：既保住
        // 「哪个目录在干活」一眼可见，也不因状态翻转挪动任何一行。
        const busyCount = isWorkspace
          ? g.sessions.filter((s) => sessionGroupKey(s, sessionId) !== 'idle').length
          : 0
        const sectionAccent =
          g.kind === 'running'
            ? 'text-gn-cyan'
            : g.kind === 'pinned' || g.kind === 'todo'
              ? 'text-gn-yellow'
              : 'text-gn-fg'
        return (
          <div key={g.key} data-gkey={g.key} className="relative">
            {/* Group header — sticky opaque bar so list rows scroll under
                it cleanly (no bleed-through). Wrapper owns sticky + solid
                fill; button only handles interaction. */}
            <div
              className="sticky top-0 z-20 flex items-center border-b border-gn-prompt-border bg-gn-bg-base"
              style={{ backgroundColor: 'var(--color-gn-bg-base)' }}
            >
              <button
                type="button"
                onClick={() => onToggleGroup(g.key)}
                onContextMenu={(e) => {
                  // Right-click a workspace group → "新建会话在此目录".
                  // Marked sections have no group-level actions.
                  if (!isWorkspace || !g.cwd) return
                  e.preventDefault()
                  e.stopPropagation()
                  onOpenMenu(
                    { kind: 'group', cwd: g.cwd },
                    { x: e.clientX, y: e.clientY, flipY: e.clientY },
                  )
                }}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 px-3 py-1 text-left hover:bg-gn-bg-highlight"
                title={isWorkspace ? g.cwd : g.label}
              >
                {/* flex + items-center：图标与文字同轴。 */}
                <span className="flex shrink-0 items-center text-gn-gutter" aria-hidden>
                  {isCollapsed ? (
                    <ChevronRight size={12} strokeWidth={2.5} />
                  ) : (
                    <ChevronDown size={12} strokeWidth={2.5} />
                  )}
                </span>
                <span
                  className={`flex min-w-0 items-center gap-1 text-[10.5px] font-medium tracking-wide ${sectionAccent}`}
                >
                  {isWorkspace && g.cwd && pinnedWorkspaces.has(g.cwd) && (
                    <span
                      className="shrink-0 text-gn-yellow"
                      title="已置顶此工作目录"
                      aria-label="已置顶"
                    >
                      <Pin size={12} strokeWidth={2.5} />
                    </span>
                  )}
                  {/* 标记视角的三个分组不再带图标——组名（思考中 / 置顶 /
                      待办）本身就是分类，行内也各有状态与标记图标。 */}
                  <span className="min-w-0 truncate">{g.label}</span>
                </span>
                {busyCount > 0 && (
                  <span
                    className="inline-flex shrink-0 items-center gap-1 text-[10px] tabular-nums text-gn-cyan"
                    title={`${busyCount} 个会话有进行中的回合 / 后台任务`}
                    aria-label={`${busyCount} 个会话在运行`}
                  >
                    <SessionStateIcon state="active" pending={false} />
                    {busyCount}
                  </span>
                )}
                <span className="shrink-0 text-[10px] tabular-nums text-gn-gutter">
                  {g.sessions.length}
                </span>
              </button>
              {/* Mobile/touch group actions — only for workspace groups. */}
              {isWorkspace && g.cwd && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation()
                    const r = e.currentTarget.getBoundingClientRect()
                    onOpenMenu(
                      { kind: 'group', cwd: g.cwd! },
                      { x: r.right - MENU_W, y: r.bottom + 4, flipY: r.top - 4 },
                    )
                  }}
                  className="mr-3 flex shrink-0 items-center justify-center rounded px-1.5 py-1 text-gn-muted hover:text-gn-fg lg:hidden"
                  title="更多操作"
                  aria-label="更多操作"
                >
                  <MoreVertical size={13} strokeWidth={2.5} />
                </button>
              )}
            </div>
            {!isCollapsed && (
              <>
                {/* agent 切换条：同一目录下 ≥2 种 runtime 才出现。横向一排
                    按钮（可横向滚动），点哪个只列哪个 agent 的会话。 */}
                {showAgentSwitch && (
                  <div
                    role="group"
                    aria-label="按 agent 筛选"
                    className="gn-no-scrollbar flex items-center gap-1 overflow-x-auto px-2 py-1"
                  >
                    {[
                      { id: 'all', label: '全部', total: g.sessions.length },
                      ...agents,
                    ].map((item) => {
                      const on = agentFilter === item.id
                      return (
                        <button
                          key={item.id}
                          type="button"
                          aria-pressed={on}
                          data-agent={item.id}
                          onClick={() => setAgentPicked(item.id)}
                          className={`shrink-0 rounded border px-1.5 py-[2px] text-[10px] leading-none transition-colors ${
                            on
                              ? 'border-gn-cyan bg-gn-bg-highlight font-medium text-gn-cyan'
                              : 'border-gn-prompt-border/60 text-gn-muted hover:border-gn-prompt-border-active hover:text-gn-fg'
                          }`}
                          title={
                            item.id === 'all'
                              ? `全部 agent 的会话（${item.total} 个）`
                              : `只看 ${item.label} 的会话（${item.total} 个）`
                          }
                        >
                          {item.label}
                          <span className="ml-1 tabular-nums opacity-70">{item.total}</span>
                        </button>
                      )
                    })}
                  </div>
                )}
                {rows.map((s) => (
                  <SessionRowView
                    key={s.sessionId}
                    s={s}
                    renamingId={renamingId}
                    renameText={renameText}
                    setRenameText={setRenameText}
                    renameInputRef={renameInputRef}
                    commitRename={commitRename}
                    cancelRename={cancelRename}
                    onOpenMenu={onOpenMenu}
                  />
                ))}
                {filteredSessions.length > defaultShown && (
                  <div className="flex">
                    {shown > defaultShown && (
                      <button
                        type="button"
                        onClick={() => onCollapseMore(g.key)}
                        className="flex flex-1 cursor-pointer items-center justify-center gap-2 px-3 py-1 text-center text-[10.5px] text-gn-muted hover:bg-gn-bg-highlight"
                        title={`收起为最近 ${defaultShown} 个会话`}
                      >
                        收起
                      </button>
                    )}
                    {filteredSessions.length > shown && (
                      <button
                        type="button"
                        onClick={() => onExpandMore(g.key)}
                        className="flex flex-1 cursor-pointer items-center justify-center gap-2 px-3 py-1 text-center text-[10.5px] text-gn-cyan hover:bg-gn-bg-highlight"
                        title={`显示更多 ${Math.min(LOAD_MORE_STEP, filteredSessions.length - shown)} 个会话`}
                      >
                        显示更多 {Math.min(LOAD_MORE_STEP, filteredSessions.length - shown)} 个
                      </button>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )
}
