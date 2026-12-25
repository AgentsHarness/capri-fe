import { usePane } from '../../hooks/usePane'
import { useTaskRows } from './useTaskRows'
import { SideQuestions } from './SideQuestions'
import { feature, extension } from '../../store/chat/extensions'
import { activeModel } from '../../store/chat/modelCatalog'
import { useEffect, useMemo, useRef, type Ref } from 'react'
import { useCodexTheme } from '../../store/theme'
import { Folder, GitBranch } from 'lucide-react'
import { hostDisconnected, sessionCapability } from '../../store/chat/runtimes'
import { useHostDisplay } from '../../hooks/useHostDisplay'
import { activeContextWindow } from '../../store/chat/model'
import { CONTENT_COLUMN_CLASS, COLUMN_PAD_X_CLASS } from '../../theme/layout'
import {
  ContextChip,
  DetachedChip,
  GoalChip,
  LiteFillChip,
  McpChip,
  SessionCostChip,
  RunningChip,
  RunningTasksBar,
  TodoChip,
} from './StatusChips'
import { baseCwd, filterRunningEntries, shortCwd } from '../../format'

/**
 * Workspace + git + status chips — the whole TUI status-bar row (branch +
 * `~`-shortened cwd on the left, ⠋N / goal / ⠋ MCP / context / queue /
 * todo / credits on the right — TUI status.push order). Click ⠋N toggles
 * the sticky {@link RunningTasksBar} under the bar.
 */
export function WorkspaceBar({
  onOpenMcp,
  topRef,
  fadeHidden,
  guest = false,
}: {
  onOpenMcp?: () => void
  /** 访客只读壳：状态芯片全部照常显示，但只有 lite 补全芯片可点；
   *  其余一律降级成静态文本（打开的面板在访客壳里没挂载，动作都是写操作）。 */
  guest?: boolean
  /** Scrollback measures this sticky bar's rendered height to offset the
   *  pinned user-prompt header below it (grows with the tasks bar). */
  topRef?: Ref<HTMLDivElement>
  /** 会话切换加载中（historyLoading）栏内内容淡出：git branch / cwd /
   *  状态芯片等旧会话数据不属于新会话，加载完毕再淡入。栏本身（背景
   *  条）保持常驻可见、高度不变。隐藏期间不可交互、不可聚焦、不进
   *  无障碍树。 */
  fadeHidden?: boolean
}) {
  const { useChatStore, useUiStore } = usePane()
  const codex = useCodexTheme()
  const disconnected = useChatStore(hostDisconnected)
  const mcp = useHostDisplay(useChatStore(s => !!feature(s, 'mcp')))
  const controlGoal = useChatStore(s => extension(s, 'host.goal', true))
  const gitInfo = useChatStore((s) => s.gitInfo)
  const cwd = useChatStore((s) => s.cwd)
  const homeDir = useChatStore((s) => s.homeDir)
  const usage = useChatStore((s) => s.usage)
  const showContext = useHostDisplay(useChatStore(s => !!s.sessionId && sessionCapability(s, 'contextUsage')))
  const sessionStatus = useChatStore((s) => s.sessionStatus)
  const goalState = useHostDisplay(useChatStore((s) => s.guestIdentity || extension(s, 'host.goal') ? s.goalState : undefined))
  const todos = useChatStore((s) => s.todos)
  const entries = useChatStore((s) => s.entries)
  const runningEntries = useMemo(() => filterRunningEntries(entries), [entries])
  const topTasks = useChatStore((s) => s.topTasks)
  const scheduledTasks = useChatStore((s) => s.scheduledTasks)
  const modelSize = useHostDisplay(useChatStore((s) => activeContextWindow(activeModel(s))))

  // ⠋N toggles sticky task list (also opened by the composer's idle
  // still-running cue — shared store flag). Auto-open when the first task
  // appears (TUI opened_by_auto) or the first scheduled task lands; user
  // hide stays until they click again or everything finishes and a new
  // one starts. Restored top-strip tasks count.
  const tasksOpen = useUiStore((s) => s.tasksBarOpen)
  const setTasksBarOpen = useUiStore((s) => s.setTasksBarOpen)
  const prevCount = useRef(0)
  const prevScheduled = useRef(0)
  const { tasks, dialog } = useTaskRows()
  const scheduledCount = scheduledTasks.length + tasks.length
  const runningCount = runningEntries.length + topTasks.length
  useEffect(() => {
    if (runningCount > 0 && prevCount.current === 0) {
      setTasksBarOpen(true)
    }
    if (scheduledCount > 0 && prevScheduled.current === 0) {
      setTasksBarOpen(true)
    }
    if (runningCount === 0 && scheduledCount === 0) {
      setTasksBarOpen(false)
    }
    prevCount.current = runningCount
    prevScheduled.current = scheduledCount
  }, [runningCount, scheduledCount, setTasksBarOpen])

  // z-30 above scrollback sticky user prompt (z-10) so todo/goal
  // dropdowns aren't covered when the sticky header is pinned.
  return (
    <div ref={topRef} className="gn-workspace-bar sticky top-0 z-30 shrink-0 bg-gn-bg-base">
      {/* Content column matches scrollback/composer (mx-auto max-w-[960px]).
          Mobile: single row (h-[37px], nowrap) with base cwd and compact chips;
          overflow chips scroll horizontally with no-scrollbar instead of
          wrapping to a second line.
          会话切换加载中（historyLoading）只有栏内内容淡出：栏本身保持
          常驻可见，高度不变（min-h 仍在布局里），wsBarH 连续测量，
          钉住的用户提示头始终与栏底齐平。 */}
      <div
        className={`${CONTENT_COLUMN_CLASS} ${COLUMN_PAD_X_CLASS} flex h-[37px] min-w-0 flex-nowrap items-center gap-x-2 py-0 text-[13px] select-none transition-opacity duration-300 ${
          fadeHidden ? 'pointer-events-none opacity-0' : 'opacity-100'
        }`}
        aria-hidden={fadeHidden || undefined}
        inert={fadeHidden || undefined}
      >
        {/* Git head (x.ai/git_head_changed) — TUI status-bar branch.
            Detached HEAD renders as a branch icon + "detached" (TUI
            render.rs: empty branch → "{icon} detached"); worktrees get
            the `wt` badge. */}
        {gitInfo?.branch ? (
          <span
            className="flex min-w-0 max-w-[28cqw] shrink-0 sm:shrink items-center gap-1 truncate font-mono text-[13px] leading-none text-gn-cyan sm:max-w-[24cqw]"
            title={
              gitInfo.isWorktree
                ? `${gitInfo.branch} · worktree${gitInfo.mainRepo ? ` of ${gitInfo.mainRepo}` : ''}`
                : gitInfo.branch
            }
          >
            <GitBranch size={12} className="shrink-0" aria-hidden />
            <span className="truncate">
              {gitInfo.branch === '(detached)' ? 'detached' : gitInfo.branch}
            </span>
            {gitInfo.isWorktree && <span className="shrink-0 text-gn-gutter">wt</span>}
          </span>
        ) : null}

        {/* Active session workspace — TUI status-bar path, `~`-shortened.
            Linked worktrees append "(worktree of <main>)" after the path
            (TUI render.rs cwd_line suffix), using the host-reported main
            repo when present. */}
        {cwd ? (
          <span
            className="gn-workspace-path flex min-w-0 max-w-[32cqw] shrink items-center truncate font-mono text-[13px] leading-none text-gn-gray-dim sm:max-w-[52cqw]"
            title={cwd}
          >
            {codex && <Folder size={15} strokeWidth={1.7} className="shrink-0" aria-hidden />}
            <span className="truncate sm:hidden">{baseCwd(cwd)}</span>
            <span className="hidden truncate sm:inline">{shortCwd(cwd, homeDir)}</span>
            {gitInfo?.isWorktree && gitInfo.mainRepo ? (
              <span
                className="hidden min-w-0 max-w-[10cqw] truncate sm:inline sm:max-w-[16cqw]"
                title={gitInfo.mainRepo}
              >
                {' '}
                (worktree of {shortCwd(gitInfo.mainRepo, homeDir)})
              </span>
            ) : null}
          </span>
        ) : null}

        {/* Chip cluster — right-aligned; wraps horizontally with no-scrollbar
            on narrow screens instead of wrapping to a second line. */}
        <div className="ml-auto flex min-w-0 max-w-[75cqw] sm:max-w-none shrink-0 flex-nowrap items-center gap-1.5 sm:gap-2 overflow-x-auto overflow-y-hidden py-0.5 gn-no-scrollbar touch-pan-x">
          {/* ⠋N toggles sticky task list · goal · ⠋ MCP · context · queue · todo · credits
              (TUI status.push order: bg_tasks → goal → mcp → context → queue → badge → credits) */}
          <RunningChip
            extraCount={scheduledCount}
            running={runningCount}
            open={tasksOpen}
            onToggle={() => setTasksBarOpen(!tasksOpen)}
          />
          {/* 游离后台进程（本 agent 无法终止的那些）——只提示，不进任务列表 */}
          <DetachedChip readonly={guest} />
          <GoalChip goalState={goalState} contextUsed={usage?.used} readonly={!controlGoal} />
          {/* 访客没有 MCP 面板，但连接数照样是只读状态读数。 */}
          {(guest || (mcp && onOpenMcp)) && <McpChip onOpen={onOpenMcp ?? (() => {})} readonly={guest} disabled={disconnected} />}
          {/* 精简回放的正文补全进度（只在有 lite 行欠着正文时出现）。
              访客唯一保留可点的芯片：补全是只读拉取。 */}
          <LiteFillChip />
          <ContextChip
            used={usage?.used}
            size={usage?.size ?? modelSize}
            agentPct={sessionStatus?.usedPercent}
            thresholdPct={sessionStatus?.autoCompactThresholdPercent}
            readonly={guest || !showContext}
            disabled={disconnected}
          />
          <QueueBadge />
          <TodoChip todos={todos} goalState={goalState} />
          {/* 会话费用（TUI status.push 末尾的 credits 位）。 */}
          <SessionCostChip />
        </div>
      </div>
      {/* Sticky task rows under the bar (not a floating popup).
          会话切换加载中随栏内内容一起淡出（旧会话任务不属于新会话）。 */}
      <div
        className={`transition-opacity duration-300 ${
 fadeHidden ? 'pointer-events-none opacity-0' : 'opacity-100'
        }`}
        aria-hidden={fadeHidden || undefined}
        inert={fadeHidden || undefined}
      >
        <RunningTasksBar
          entries={runningEntries}
          topTasks={topTasks}
          open={tasksOpen}
          readonly={guest}
        >
          {tasks.length > 0 && tasks}
        </RunningTasksBar>
        {dialog}
        {!guest && <SideQuestions />}
      </div>
    </div>
  )
}

/**
 * `+N` queue badge — TUI queue item (accent_user, after the context
 * chip): mid-turn queued prompt count. Hidden at 0; click expands /
 * collapses the composer's inline queue strip (no popup).
 *
 * 展开/收起只是本页的显示开关：访客同样能点（队列条在只读态里不挂
 * 发送 / 编辑 / 删除 / 拖拽）。
 */
function QueueBadge() {
  const { usePromptQueue, useUiStore } = usePane()
  const queue = usePromptQueue((s) => s.queue)
  const open = useUiStore((s) => s.queuePanelOpen)
  const setQueuePanelOpen = useUiStore((s) => s.setQueuePanelOpen)
  if (queue.length === 0) return null
  return (
    <button
      type="button"
      onClick={() => setQueuePanelOpen(!open)}
      aria-expanded={open}
      className={`inline-flex shrink-0 items-center whitespace-nowrap rounded px-1 py-0.5 font-mono text-[12px] leading-none tabular-nums text-gn-fg2 hover:bg-gn-bg-highlight ${ open ? 'bg-gn-bg-highlight' : '' }`}
      title={open ? '收起排队消息' : `展开排队消息 · ${queue.length} 条`}
    >
      +{queue.length}
    </button>
  )
}
