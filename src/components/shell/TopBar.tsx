import { usePane } from '../../hooks/usePane'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useCodexTheme } from '../../store/theme'
import { buildSessionRowIndex } from '../../store/chat/sessionRows'
import {
  Boxes,
  ChevronDown,
  ChevronUp,
  Columns2,
  EllipsisVertical,
  Eye,
  Gauge,
  GitBranch,
  History,
  LogOut,
  Palette,
  Plus,
  Puzzle,
  Settings,
  SquarePen,
  X,
} from 'lucide-react'
import { hostDisconnected } from '../../store/chat/runtimes'
import { useHostDisplay } from '../../hooks/useHostDisplay'
import { workspaceCan } from '../../store/chat/workspace'
import { feature } from '../../store/chat/extensions'
import { canManageExtensions } from '../../store/chat/commandAccess'
import { useAnchoredPanel } from '../../hooks/useAnchoredPanel'
import { useMinWidth } from '../../hooks/useMinWidth'
import { ThemeOptions, ThemePicker } from './ThemePicker'
import { chromeBtnClass } from '../../theme/layout'
import { SessionHistoryList } from '../session/SessionHistoryList'
import { SessionListHeader } from '../session/SessionListHeader'
import { SessionSearchBox } from '../session/SessionSearchBox'
import { pickLayerError } from '../../lib/layerErr'
import { LayerErrNotice } from './LayerErrNotice'
import { MagpiePanel } from '../panels/host/MagpiePanel'
import { deferredPanel } from '../panels/DeferredPanel'
import { TopBarHostSwitcher } from './TopBarHostSwitcher'

const SubscribersPanelDeferred = deferredPanel(() => import('../panels/host/SubscribersPanel'))

function SessionTitle() {
  const { useChatStore } = usePane()
  const id = useChatStore((s) => s.sessionId)
  const title = useChatStore((s) => s.sessionTitle)
  const sessions = useChatStore((s) => s.sessions)
  const workspaces = useChatStore((s) => s.workspaces)
  const label = useMemo(() => {
    if (!id) return '新对话'
    return title?.trim() || buildSessionRowIndex(sessions, workspaces).get(id)?.title || '未命名会话'
  }, [id, title, sessions, workspaces])
  return <h1 className="min-w-0 flex-1 truncate text-[15px] font-semibold text-gn-fg" title={label}>{label}</h1>
}

/**
 * Minimal top chrome — closer to TUI status (gray on bg_base) than a fat web header.
 * Host switcher pre-wired for multi-host; git branch + session actions
 * (fork / rename / recap) live off the x.ai extension surface.
 */
export function TopBar({
  hostSlot,
  compact = false,
  onSplit,
  onSwitchPane,
  onOpenMcp,
  onOpenGit,
  mcpOpen,
  gitOpen,
  onLogout,
  onEnterGuest,
}: {
  hostSlot?: HTMLDivElement | null
  compact?: boolean
  onSplit?: () => void
  onSwitchPane?: () => void
  onOpenMcp?: () => void
  onOpenGit?: () => void
  /** MCP / git 面板是否打开（顶栏按钮选中态；点击已打开的按钮关闭）。 */
  mcpOpen?: boolean
  gitOpen?: boolean
  /** 退出登录：只清 hub 那把（各台 host 的近路钥匙保留）。无密钥时不显示。 */
  onLogout?: () => void
  /**
   * 切换到访客模式（左上角 host 列表里，退出登录上方）。本地没有存过访客
   * 令牌时由调用方弹门禁要求输入。纯 local 模式没有 hub 承载白名单，不显示。
   */
  onEnterGuest?: () => void
}) {
  const { surface, transport, useChatStore, useUiStore } = usePane()
  const codex = useCodexTheme()
  const disconnected = useChatStore(hostDisconnected)
  const { canViewGit, canWriteGit, mcp, extensions } = useHostDisplay({
    canViewGit: useChatStore(s => workspaceCan(s, 'gitRead')),
    canWriteGit: useChatStore(s => workspaceCan(s, 'gitWrite')),
    mcp: useChatStore(s => !!feature(s, 'mcp')),
    extensions: useChatStore(s => (['hooks', 'plugins', 'skills', 'workflows'] as const).find(tab => canManageExtensions(s, tab))),
  })
  const gitTitle = canWriteGit
    ? 'Git 面板 — 工作区状态 / diff / 提交'
    : 'Git 面板 — 工作区状态 / diff（只读）'
  const feSubscribers = useChatStore((s) => s.feSubscribers)
  const showSubscribers = useHostDisplay(feSubscribers != null)
  const mode = useChatStore((s) => s.mode)
  const layerErrors = useChatStore((s) => s.layerErrors)
  const resetToEmpty = useChatStore((s) => s.resetToEmpty)
  const historyOpen = useChatStore((s) => s.historyOpen)
  const openHistory = useChatStore((s) => s.openHistory)
  const closeHistory = useChatStore((s) => s.closeHistory)
  const extensionsOpen = useUiStore((s) => s.overlay?.kind === 'extensions')
  const settingsOpen = useUiStore((s) => s.overlay?.kind === 'settings')
  const magpieOpen = useUiStore((s) => s.overlay?.kind === 'magpie')
  const magpieHost = useChatStore((s) => s.mode === 'hub' ? s.selectedHostId : s.hostId)
  const openOverlay = useUiStore((s) => s.openOverlay)
  const closeOverlay = useUiStore((s) => s.closeOverlay)
  const sidebarCollapsed = useUiStore((s) => s.sidebarCollapsed)
  const toggleSidebar = useUiStore((s) => s.toggleSidebar)

  const [subscribersOpen, setSubscribersOpen] = useState(false)
  // Mobile (lg:hidden) "更多" menu — the secondary action buttons fold
  // into one ⋮ trigger; clicking expands them vertically.
  const [moreOpen, setMoreOpen] = useState(false)
  // 窄屏时顶栏控件会换行，锚点可能落到屏幕左侧；两个下拉都按实测锚点夹取，
  // 避免 fixed/absolute 面板整体跑出视口。
  const historyAnchorRef = useRef<HTMLDivElement>(null)
  const moreAnchorRef = useRef<HTMLDivElement>(null)
  const historyPanel = useAnchoredPanel({
    open: historyOpen,
    anchorRef: historyAnchorRef,
    maxWidth: codex ? 360 : 320,
    vwFraction: codex ? 0.94 : 0.84,
    gap: codex ? 8 : 4,
  })
  const morePanel = useAnchoredPanel({
    open: moreOpen,
    anchorRef: moreAnchorRef,
    maxWidth: 256,
    vwFraction: 0.9,
  })
  // 层错误提示在窄屏独立成行、lg 起回到主行内联。用与 Tailwind lg 相同的
  // 1024px 断点只在两个位置间挂载一份提示，避免重复的 role=alert。
  const desktopViewport = useMinWidth(1024, 'viewport')
  const isDesktop = desktopViewport && !compact
  const mobileLabelClass = codex ? 'max-[23rem]:sr-only' : undefined
  // history 下拉的会话搜索（与桌面侧边栏同一套 SessionSearchBox：按钮
  // 展开 → 命中接管列表；打开命中或收起下拉后归位）。
  const [filterSlot, setFilterSlot] = useState<HTMLSpanElement | null>(null)
  const [historySearchOpen, setHistorySearchOpen] = useState(false)
  const [historySearchActive, setHistorySearchActive] = useState(false)
  // 收起下拉同时归位搜索：下次打开回到紧凑列表态。
  const closeMobileHistory = useCallback(() => {
    closeHistory()
    setHistorySearchOpen(false)
    setHistorySearchActive(false)
  }, [closeHistory])
  // Esc 收起移动端历史下拉 / 更多菜单（冒泡阶段：让内部搜索框与右键菜单优先消费）。
  useEffect(() => {
    if (!historyOpen && !moreOpen) return
    const onKey = (e: KeyboardEvent) => {
      if (!surface.ownsKeys(e) || e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return
      e.preventDefault()
      e.stopPropagation()
      if (moreOpen) setMoreOpen(false)
      if (historyOpen) closeMobileHistory()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [surface, historyOpen, moreOpen, closeMobileHistory])
  // The theme row expands inline (accordion) inside the 更多 menu.
  const [themeExpanded, setThemeExpanded] = useState(false)
  const layerErr = pickLayerError(layerErrors)
  const separateNoticeRow = !codex && !isDesktop
  // 退出登录：hub 模式下它在 Host 切换面板里（两端共用）。
  // 纯 local 模式左上角是静态 Localhost 标签、没有切换入口，退出留在
  // 右上角（桌面）/ ⋮ 菜单（移动端），否则无处可点。
  const logoutInChrome = mode === 'local' && !!onLogout && !!transport.getAccessToken()
  const hostSwitcher = <TopBarHostSwitcher desktop={desktopViewport} onEnterGuest={onEnterGuest} onLogout={onLogout} />

  // relative z-40 so history/more dropdowns stack above WorkspaceBar
  // (sticky z-30) and scrollback sticky prompts (z-10). Without a stacking
  // context on this chrome, absolute z-40 children still lose to later
  // siblings and chat text "shows through" the history panel.
  return (
    <header className="gn-topbar relative z-40 w-full min-w-0 max-w-[100cqw] select-none border-b border-gn-prompt-border bg-gn-bg-base pt-[env(safe-area-inset-top)] touch-pan-x overscroll-none [&_button:disabled]:cursor-not-allowed [&_button:disabled]:opacity-50">
      {/* Main row: host switcher + subscribers + actions. 始终单行、宽度
          不超过视口：窄屏时由 host 名称截断让位，new/history/更多 永不
          换行。 */}
      <div className="gn-topbar-row flex w-full min-w-0 shrink-0 flex-nowrap items-center gap-2 px-3 py-[6px] sm:px-4 text-[12px] text-gn-muted">
        {/* Desktop-only sidebar collapse toggle — sits left of the host switcher. */}
        <button
          type="button"
          onClick={toggleSidebar}
          aria-label={sidebarCollapsed ? '展开会话侧边栏' : '折叠会话侧边栏'}
          title={sidebarCollapsed ? '展开会话侧边栏' : '折叠会话侧边栏'}
          className={`hidden min-h-8 items-center rounded px-1.5 hover:bg-gn-bg-highlight hover:text-gn-fg ${compact ? '' : 'lg:inline-flex'}`}
        >
          <svg
            width="13"
            height="13"
            viewBox="0 0 14 14"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
            className="shrink-0"
            aria-hidden
          >
            <rect x="1.2" y="2.2" width="11.6" height="9.6" rx="1" />
            <line x1="5" y1="2.2" x2="5" y2="11.8" />
            <path d="M2.4 5h1.4M2.4 8h1.4" />
          </svg>
        </button>
        {codex && isDesktop && <SessionTitle />}
        {codex && isDesktop && !sidebarCollapsed && mode === 'hub' && hostSlot
          ? createPortal(hostSwitcher, hostSlot)
          : hostSwitcher}

        {/* Hub 在线 FE 订阅数：紧跟 host 块右侧。数字来自 hub 的 hello /
            subscribers_changed（/ws/fe 连接总数，含本页）；访客的 hello
            不带该字段，因此不渲染，避免显示一个假的 0。人物图标把裸数字读成「在线订阅者」，
            与左右两侧的纯按钮区分开。点开 = 订阅者详情（地址 / 设备 /
            哪把令牌 / 正在看哪个会话），数据来自 GET /api/subscribers。 */}
        {mode === 'hub' && (showSubscribers || feSubscribers != null) && (
          <button
            type="button"
            disabled={feSubscribers == null}
            onClick={() => setSubscribersOpen(true)}
            aria-haspopup="dialog"
            aria-expanded={subscribersOpen}
            className="gn-subscribers inline-flex min-h-8 shrink-0 items-center gap-1 rounded px-1.5 py-0.5 font-mono text-[11px] leading-none tabular-nums text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg"
            title={feSubscribers == null ? '等待 Hub 重连' : `Hub 当前 ${feSubscribers} 个 FE 在线订阅（含本页）`}
            aria-label={feSubscribers == null ? 'Hub 在线 FE 订阅数暂不可用' : `Hub 在线 FE 订阅数 ${feSubscribers}，点击查看详情`}
          >
            <Eye size={12} strokeWidth={2} className="shrink-0 text-gn-gutter" aria-hidden />
            {feSubscribers ?? '—'}
          </button>
        )}
        {subscribersOpen && (
          <SubscribersPanelDeferred onClose={() => setSubscribersOpen(false)}>
            {({ SubscribersPanel }) => <SubscribersPanel onClose={() => setSubscribersOpen(false)} />}
          </SubscribersPanelDeferred>
        )}
        {magpieOpen && <MagpiePanel key={magpieHost} hostId={magpieHost} />}

        {layerErr && !separateNoticeRow && (
          <LayerErrNotice
            key={`${layerErr.layer}:${layerErr.err.at}`}
            layer={layerErr.layer}
            err={layerErr.err}
            className="min-w-0 max-w-[26rem]"
          />
        )}

        {(!codex || !isDesktop) && <div className="min-w-0 flex-1" />}

        {/* Desktop-only inline actions — on mobile they fold into the ⋮ menu below. */}
        <div className={`gn-top-actions hidden shrink-0 items-center gap-2 ${compact ? '' : 'lg:flex'}`}>
          {onSplit && (
            <button type="button" title="分屏查看会话" onClick={onSplit} className={chromeBtnClass()}>
              <Columns2 size={14} aria-hidden />
              <span className="sr-only">分屏</span>
            </button>
          )}
          <ThemePicker />
          {mcp && onOpenMcp && (
            <button
              disabled={disconnected}
              type="button"
              onClick={onOpenMcp}
              aria-pressed={!!mcpOpen}
              className={chromeBtnClass(!!mcpOpen)}
              title="MCP 服务器状态"
            >
              <Boxes size={13} strokeWidth={2} aria-hidden />
              <span className="sr-only">MCP</span>
            </button>
          )}
          {canViewGit && onOpenGit && (
            <button
              disabled={disconnected}
              type="button"
              onClick={onOpenGit}
              aria-pressed={!!gitOpen}
              className={chromeBtnClass(!!gitOpen)}
              title={gitTitle}
            >
              <GitBranch size={13} strokeWidth={2} aria-hidden />
              <span className="sr-only">Git</span>
            </button>
          )}
          {extensions && <button
            disabled={disconnected}
            type="button"
            onClick={() =>
              extensionsOpen
                ? closeOverlay()
                : openOverlay({ kind: 'extensions', tab: extensions })
            }
            aria-pressed={extensionsOpen}
            className={chromeBtnClass(extensionsOpen)}
            title="扩展（/hooks /plugins /skills /workflows）"
          >
            <Puzzle size={13} strokeWidth={2} aria-hidden />
            <span className="sr-only">扩展</span>
          </button>}
          <button
            type="button"
            onClick={() => (magpieOpen ? closeOverlay() : openOverlay({ kind: 'magpie' }))}
            aria-pressed={magpieOpen}
            aria-haspopup="dialog"
            className={chromeBtnClass(magpieOpen)}
            title="Magpie 额度与用量"
          >
            <Gauge size={13} strokeWidth={2} aria-hidden />
            <span className="sr-only">额度</span>
          </button>
          <button
            type="button"
            onClick={() => (settingsOpen ? closeOverlay() : openOverlay({ kind: 'settings' }))}
            aria-pressed={settingsOpen}
            className={chromeBtnClass(settingsOpen)}
            title="设置（F2）"
          >
            <Settings size={13} strokeWidth={2} aria-hidden />
            <span className="sr-only">设置</span>
          </button>
          {logoutInChrome && (
            <button
              type="button"
              onClick={onLogout}
              className={chromeBtnClass()}
              title="退出登录（清掉本机保存的 Hub 密钥；各台 Host 的近路钥匙保留）"
            >
              <LogOut size={13} strokeWidth={2} aria-hidden />
              <span className="sr-only">退出</span>
            </button>
          )}
        </div>
        {/* Mobile-only new — sits left of history (no ⋮ dive needed).
            Desktop relies on the sidebar "会话 new" header button. */}
        <div className={compact ? 'shrink-0' : 'shrink-0 lg:hidden'}>
          <button
            type="button"
            onClick={() => resetToEmpty()}
            className={chromeBtnClass()}
            title="新建会话（先进入空状态选择工作目录）"
          >
            {codex ? <SquarePen aria-hidden /> : <Plus size={13} strokeWidth={2} aria-hidden />}
            <span className={mobileLabelClass}>新对话</span>
          </button>
        </div>
        {/* Mobile-only history trigger — desktop history lives in the persistent left sidebar. */}
        <div ref={historyAnchorRef} className={compact ? 'relative shrink-0' : 'relative shrink-0 lg:hidden'}>
          <button
            type="button"
            onClick={() => (historyOpen ? closeMobileHistory() : void openHistory())}
            className={chromeBtnClass(historyOpen)}
            aria-pressed={historyOpen}
            title="加载历史会话"
          >
            <History size={13} strokeWidth={2} aria-hidden />
            <span className={mobileLabelClass}>历史</span>
          </button>
          {historyOpen && (
            <>
              <div
                data-history-backdrop=""
                className="fixed inset-0 z-30 cursor-default bg-[var(--dialog-veil,rgb(0_0_0/16%))]"
                aria-hidden="true"
                onClick={closeMobileHistory}
              />
              {/* Mobile dropdown — renders the SAME workspace-grouped list as
                  the desktop sidebar (SessionHistoryList), so the two ends
                  stay in sync (分组 / 折叠 / 加载更多 / 重命名 / 删除)，
                  plus the same「会话 + 刷新 + 搜索」header
                  (SessionListHeader). Session search mirrors the desktop
                  sidebar: button → SessionSearchBox replaces the grouped
                  list while a query is active; opening a hit also closes
                  the dropdown.
                  Placed from the measured trigger rect and clamped to the
                  viewport: on a narrow phone the top-bar controls wrap and
                  the history button can land near the LEFT edge, where a
                  plain right-0 anchor pushed most of the panel off-screen.
                  Header is outside the scroll area (flex-col) so the list's
                  sticky group headers stick below it instead of sliding
                  underneath. */}
              {historyPanel && (
              <div
                className="gn-history-menu fixed z-40 flex max-h-[65cqh] flex-col overflow-hidden gn-menu isolate"
                style={{
                  left: historyPanel.left,
                  top: historyPanel.top,
                  width: historyPanel.width,
                }}
              >
                {/* py-1.5（非 py-2）：给 labeled 大按钮留高度的同时，
                    头部总高保持 37px 不变。 */}
                <div className="gn-history-toolbar flex min-h-[37px] shrink-0 items-center gap-2 border-b border-gn-prompt-border px-3 py-1.5">
                  <SessionListHeader
                    filterRef={setFilterSlot}
                    alignRight
                    labeled
                    searchOpen={historySearchOpen}
                    onToggleSearch={() => setHistorySearchOpen((v) => !v)}
                  />
                  <button
                    type="button"
                    onClick={closeMobileHistory}
                    aria-label="close"
                    title="关闭"
                    className="gn-history-close inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-gn-gutter transition-colors hover:bg-gn-bg-highlight hover:text-gn-fg"
                  >
                    <X size={13} strokeWidth={2.5} aria-hidden />
                  </button>
                </div>
                {historySearchOpen && (
                  <SessionSearchBox
                    onActive={setHistorySearchActive}
                    onRequestClose={() => {
                      // 打开命中后：搜索归位，下拉一并收起（会话已切换）。
                      setHistorySearchOpen(false)
                      setHistorySearchActive(false)
                      closeHistory()
                    }}
                  />
                )}
                {/* 与桌面侧栏同一个列表：关原生锚定，重排位置交给
                    SessionHistoryList 的 useScrollAnchor（取消待办不挪视口）。 */}
                <div
                  className="gn-history-scroll gn-no-scrollbar min-h-0 scroll-pt-10 overflow-y-auto touch-pan-y overscroll-contain"
                  style={{ overflowAnchor: 'none' }}
                >
                  {historySearchOpen && historySearchActive ? null : <SessionHistoryList filterSlot={filterSlot} />}
                </div>
              </div>
              )}
            </>
          )}
        </div>

        {/* Mobile-only "更多" — the secondary action buttons fold into one ⋮
            trigger; clicking expands them vertically under the button. */}
        <div ref={moreAnchorRef} className={compact ? 'relative shrink-0' : 'relative shrink-0 lg:hidden'}>
          <button
            type="button"
            onClick={() => setMoreOpen((v) => !v)}
            aria-expanded={moreOpen}
            aria-label="更多操作"
            title="更多操作"
            className={chromeBtnClass(moreOpen)}
          >
            <EllipsisVertical size={13} strokeWidth={2} aria-hidden />
          </button>
          {moreOpen && (
            <>
              <button
                type="button"
                className="fixed inset-0 z-30 cursor-default"
                aria-label="关闭更多操作"
                onClick={() => setMoreOpen(false)}
              />
              {morePanel && (
              <div
                role="group"
                aria-label="更多操作"
                className="fixed z-40 gn-more max-h-[70cqh] overflow-y-auto! gn-menu touch-pan-y overscroll-contain"
                style={{ left: morePanel.left, top: morePanel.top, width: morePanel.width }}
              >
                <div className="px-3 pb-1 pt-1.5 text-[10px] uppercase tracking-wider text-gn-gutter">
                  更多
                </div>
                {onSwitchPane && (
                  <button
                    type="button"
                    aria-haspopup="dialog"
                    onClick={() => {
                      setMoreOpen(false)
                      onSwitchPane()
                    }}
                    className="flex w-full min-h-9 items-center gap-2 px-3 py-2 text-left text-[12px] text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg"
                  >
                    <Columns2 size={14} strokeWidth={2} aria-hidden />
                    切换实例
                  </button>
                )}
                {/* theme — inline accordion, same options as the desktop picker. */}
                <button
                  type="button"
                  aria-expanded={themeExpanded}
                  onClick={() => setThemeExpanded((v) => !v)}
                  className="flex w-full min-h-9 items-center gap-2 px-3 py-2 text-left text-[12px] text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg"
                  title={themeExpanded ? '收起主题选项' : '展开主题选项'}
                >
                  <Palette size={14} strokeWidth={2} aria-hidden />
                  <span className="min-w-0 flex-1">主题</span>
                  <span className="shrink-0 text-gn-gutter" aria-hidden>
                    {themeExpanded ? (
                      <ChevronUp size={13} strokeWidth={2} />
                    ) : (
                      <ChevronDown size={13} strokeWidth={2} />
                    )}
                  </span>
                </button>
                {themeExpanded && (
                  <div className="border-t border-gn-prompt-border/60">
                    <ThemeOptions
                      onSelect={() => {
                        setMoreOpen(false)
                        setThemeExpanded(false)
                      }}
                    />
                  </div>
                )}
                {mcp && onOpenMcp && (
                  <button
                    disabled={disconnected}
                    type="button"
                    onClick={() => {
                      setMoreOpen(false)
                      onOpenMcp()
                    }}
                    className="flex w-full min-h-9 items-center gap-2 px-3 py-2 text-left text-[12px] text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg"
                    title="MCP 服务器状态"
                  >
                    <Boxes size={14} strokeWidth={2} aria-hidden />
                    MCP
                  </button>
                )}
                {canViewGit && onOpenGit && (
                  <button
                    disabled={disconnected}
                    type="button"
                    onClick={() => {
                      setMoreOpen(false)
                      onOpenGit()
                    }}
                    className="flex w-full min-h-9 items-center gap-2 px-3 py-2 text-left text-[12px] text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg"
                    title={gitTitle}
                  >
                    <GitBranch size={14} strokeWidth={2} aria-hidden />
                    Git
                  </button>
                )}
                {extensions && <button
                  disabled={disconnected}
                  type="button"
                  onClick={() => {
                    setMoreOpen(false)
                    openOverlay({ kind: 'extensions', tab: extensions })
                  }}
                  className="flex w-full min-h-9 items-center gap-2 px-3 py-2 text-left text-[12px] text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg"
                  title="扩展（/hooks /plugins /skills /workflows）"
                >
                  <Puzzle size={14} strokeWidth={2} aria-hidden />
                  扩展
                </button>}
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false)
                    openOverlay({ kind: 'magpie' })
                  }}
                  className="flex w-full min-h-9 items-center gap-2 px-3 py-2 text-left text-[12px] text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg"
                  title="Magpie 额度与用量"
                >
                  <Gauge size={14} strokeWidth={2} aria-hidden />
                  额度与用量
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false)
                    openOverlay({ kind: 'settings' })
                  }}
                  className="flex w-full min-h-9 items-center gap-2 px-3 py-2 text-left text-[12px] text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg"
                  title="设置（F2）"
                >
                  <Settings size={14} strokeWidth={2} aria-hidden />
                  设置
                </button>
                {logoutInChrome && (
                  <button
                    type="button"
                    onClick={() => {
                      setMoreOpen(false)
                      onLogout?.()
                    }}
                    className="flex w-full min-h-9 items-center gap-2 px-3 py-2 text-left text-[12px] text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg"
                    title="退出登录（清掉本机保存的 Hub 密钥；各台 Host 的近路钥匙保留）"
                  >
                    <LogOut size={14} strokeWidth={2} aria-hidden />
                    退出登录
                  </button>
                )}
              </div>
              )}
            </>
          )}
        </div>
      </div>
      {/* 窄屏层错误 / 警告：主行始终 nowrap，提示单独占第二行。 */}
      {layerErr && separateNoticeRow && (
        <div className="px-3 pb-1 sm:px-4">
          <LayerErrNotice
            key={`${layerErr.layer}:${layerErr.err.at}`}
            layer={layerErr.layer}
            err={layerErr.err}
            className="w-full"
          />
        </div>
      )}
    </header>
  )
}
