import type { PaneOwner } from '../paneScope'
import type { ChatState } from './types'
import { taskPollFor } from './topTasks'
import { uiFor } from '../ui'
import { turnTimersFor } from './turnLifecycle'
import { globalsFor } from './globals'
import { resetToolFillCache } from './historyFill'
import { clearSubagentTurnAnchors } from './subagentView'

/**
 * 清空当前会话的全部本地状态，落到"无会话"空状态（sessionId 置空，
 * 直到宿主 ready(newSessionId) 到达前，session 级事件一律丢弃，防止
 * 跨会话串扰）。newSession 与"删除当前会话落到空状态"共用同一份 reset。
 * 权限模式（permissionMode：ask/auto/always-approve）是进程级全局状态，跟随 agent
 * 广播，**不随会话复位**；planMode 是会话态，随复位清空（由下次
 * replay/load 恢复）。
 */
export function resetSessionState(
  set: (partial: Partial<ChatState>) => void,
  overrides?: Partial<ChatState>,
  owner: PaneOwner = set,
): void {
  const { clearHistoryWindowBuffer, runtime } = globalsFor(owner)
  const { clearTopTaskTimer } = taskPollFor(owner)
  const { useUiStore } = uiFor(owner)
  const { clearSubagentSettleTimer, clearTurnBlipTimer } = turnTimersFor(owner)
  // Every reset invalidates async work even when it is not followed by a
  // session/new request (for example, the New button's empty state).
  clearHistoryWindowBuffer()
  clearTopTaskTimer()
  resetToolFillCache(owner)
  clearSubagentTurnAnchors(owner)
  runtime.sessionSwitchGen += 1
  useUiStore.getState().closeOverlay('diff-review')
  useUiStore.getState().closeOverlay('memory')
  set({
    entries: [],
    liveStream: null,
    currentStreamStartMs: undefined,
    lastCompletedTurn: undefined,
    // Clear the session anchor: until the host's ready(newSessionId)
    // arrives, session-scoped events are dropped (no cross-session leak).
    sessionId: undefined,
    compaction: undefined,
    modelCatalogScope: undefined, modelDeferred: undefined, modelWriting: undefined, pendingMode: undefined, modeWriting: undefined, pendingModel: undefined,
    currentModelId: undefined, modelName: undefined, reasoningEffort: undefined, models: [],
    cwd: undefined,
    draftActive: false,
    emptyCwd: undefined,
    draftDirectories: undefined,
    emptyCwdByHost: {},
    // worktree 开关是空状态的一次性意图：会话锚定后即失效（首条消息已经
    // 用过它），下次落到空状态要从关开始，不能带着上次的开关与名称。
    emptyWorktree: false,
    emptyWorktreeLabel: undefined,
    emptyWorktreeBusy: false,
    // 会话级失败提示随视图复位：新视图不该残留上一个会话的加载失败。
    historyLoadError: undefined,
    openAssistantId: undefined,
    openThoughtId: undefined,
    pendingOptimisticUserId: undefined,
    awaitingNext: false,
    // 复位必须同步重置 conn：旧会话的回合还在 host 跑（本端不再显示它），
    // 若沿用 busy，状态栏会渲染成"就绪 + 旧回合残留计时器"，且旧回合
    // done 走"不同会话"分支不会把 conn 收回，conn 会永久卡在 busy，
    // 新会话的消息也会被 turnIsLive 误判而错误排队。置 ready = 本端
    // 没有活跃回合，诚实的空闲状态；新会话的 ready 事件会再锚定。
    conn: 'ready',
    phaseText: '就绪',
    // 操作反馈是上一个会话的回执（切模式 / 重命名 / 删除…），idleStatusLine
    // 优先读它；不随复位清空会让旧会话的回执永久顶掉新会话的相位文案。
    statusText: '',
    retrying: undefined,
    // 复位作废在飞的建会话 POST（过期响应的 finally 有 generation 守卫，
    // 不会再把标志顶回）：composer 锁定随复位解除，避免残留卡死。
    newSessionPending: false,
    lastSentPromptId: undefined,
    recapPendingFor: undefined,
    memoryCommandPending: undefined,
    recapCache: {},
    toolIndex: {},
    pending: [],
    sessionStats: undefined, statsFreshAt: undefined, statsReadAt: undefined, statsFailed: false,
    statsScopeKey: undefined, lastUsageEvent: undefined, lastUsageSeq: undefined, metricsRevision: undefined,
    xaiRequests: [],
    // 访客状态属于「当前会话」：切会话后必须重拉，不能把上一个会话的
    // 「在等审批」挂在新视图上。
    guestSessionState: undefined,
    diffReview: undefined,
    memoryListing: undefined,
    memoryStatus: undefined,
    memoryError: undefined,
    memoryNotice: undefined,
    subagentIndex: {},
    pendingSubagentFinishes: {},
    subagentChildIndex: {},
    subagentViews: {},
    bgTaskIndex: {},
    topTasks: [],
    // 游离进程提示跟着会话走：清掉 key，下一个会话的探活才能重新判定"变了"。
    detachedTasks: [],
    detachedHintKey: null,
    runningProbeTaskIds: [], activityFinished: undefined,
    gitInfo: undefined,
    // 权限模式是进程级全局状态（agent 客户端级广播），不随会话复位；
    // planMode 是会话态，复位清空（replay/current_mode_update 恢复）。
    planMode: false,
    catalogs: undefined,
    mcpServers: [],
    mcpInit: undefined,
    selectedId: null,
    focusMode: 'prompt',
    expandedGroups: new Set(),
    viewerEntryId: null,
    viewerTask: undefined,
    followUps: undefined,
    followUpsResponseId: undefined,
    // 标题/目标/工作流是会话级状态：切会话必须清空，否则新会话沿用
    // 旧会话的标题、目标芯片与工作流面板。
    sessionTitle: undefined,
    goalState: undefined,
    goalReceivedAt: undefined,
    workflowRuns: {},
    sessionInbox: [],
    historySessionId: undefined,
    historyCwd: undefined,
    historyTotalCount: undefined,
    historyLoadedCount: 0,
    historyLoadedStart: undefined,
    historyHasMore: false,
    // 复位即弃用一切在途历史加载：不在此清会让旧会话 loadHistory 的
    // 完成回调把历史灌进新会话、或让 historyLoading 卡住新会话的发送
    // （send 的 historyLoading 守卫会 toast 拒发）。loadHistory 完成时
    // 的 staleLoad 守卫只收口标志，不污染状态。
    historyLoading: false,
    historyLoadingMore: false,
    historyLoadedAt: undefined,
    historyPromptStarts: undefined,
    historyPromptPreviews: undefined,
    historyTurnIdx: 0,
    historyPrependedAt: undefined,
    historyAnchorId: undefined,
    liteFillBusy: 0,
    todoCounts: undefined,
    todos: undefined,
    // A fresh session starts with an empty context window — drop the
    // previous session's usage or the top-right context chip keeps
    // showing the old conversation's tokens until the first
    // usage_update/turn_completed arrives (loadHistory already resets
    // this; newSession was the only path that missed it).
    usage: undefined, compactWindow: undefined,
    // session_status 快照同样按会话：新会话首帧前不得沿用旧会话的费用/
    // 窗口（该 kind 不持久化，回放不会重新注入）。
    sessionStatus: undefined,
    // 瞬态阻塞态（hook 等待）跟着会话走：不重新生成，只能由新会话的
    // hook_run_started 重新点亮。
    runningHook: null,
    turnStartedAt: undefined,
    currentPromptId: undefined,
    pendingRunningAdoption: undefined,
    promptAcceptedAt: undefined,
    genRate: undefined,
    scheduledTasks: [],
    ...overrides,
  })
  // 跨会话防线：会话复位时撤销在飞的子代理收口兜底——它属于离开的
  // 会话，绝不能在新会话里触发收口（F1 的 sessionId 守卫之外的兜底）。
  clearSubagentSettleTimer()
  // 同款防线：HTTP 瞬断看门狗属于离开的会话，复位即弃（触发时也有
  // sessionId/turnStartedAt 守卫，这里是双保险）。
  clearTurnBlipTimer()
  // The prompt queue is per-session widget state: the session-tracking
  // subscription below (switchSession on every sessionId change) stashes
  // this session's queue under its id when the anchor clears here, and
  // the queue returns when the session becomes active again.
}
