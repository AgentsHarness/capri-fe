import { extension, extensionScope, feature } from './extensions'
import { settingsFor } from '../settings'
import { modesFor } from './modePersist'
import { turnIsLive } from './turnStatus'
import { adoptTurn } from './turnLifecycle'
import { queueViewFor } from './queueAccess'
import { viewRuntime } from './runtimes'
import { workspaceScope } from './workspace'
import { loadStr, saveBool } from '../../lib/storage'
import { create } from 'zustand'
import { bindStore, paneService } from '../paneScope'
import { queueFor } from '../promptQueue'
import { toastFor } from '../toast'
import { uiFor } from '../ui'
import type { ChatState, SetState } from './types'
import { CANCEL_SUBAGENTS_PREF_KEY, loadCancelSubagentsPref } from './cancelPref'
import { handleChatEvent } from './events'
import { replayUpdates, type ReplayPage } from './envelopeReplay'
import { streamFor } from './stream'
import { continueSession as loadContinueSession } from './continueSession'
import { loadHistory as loadSessionHistory } from './loadHistory'
import { loadMoreHistory as loadOlderHistory } from './loadMoreHistory'
import { jumpToPrompt as doJumpToPrompt } from './jumpToPrompt'
import { sendPrompt } from './send'
import {
  fillEntryDetail,
  fillLiteWindow,
  fillAllLiteTurns,
  registerHistoryFillStore,
} from './historyFill'
import { appendEntry, type EntryWithoutId } from './entries'
import { canManageExtensions, historyShortcut } from './commandAccess'
import { initChat } from './actions/init'
import { goalActions } from './actions/goal'
import { hostActions, resendUndeliveredPrompt } from './actions/hosts'
import { memoryActions } from './actions/memory'
import { noticeActions } from './actions/notices'
import { livePollActions } from './actions/livePoll'
import { cancelActions } from './actions/cancel'
import { modeActions } from './actions/modes'
import { replyActions } from './actions/replies'
import { branchActions } from './actions/branches'
import { sessionOperations } from './actions/sessionOperations'
import { extensionActions } from './actions/extensions'
import { liveTaskActions } from './actions/liveTasks'
import { sessionActions } from './actions/session'
import { viewerActions } from './actions/viewer'
import { guestActions } from './actions/guest'
import { blockGuestWrite } from './guestMode'
import { KEY } from '../../lib/keys'

export const chatFor = paneService(pane => {
  const { transport } = pane
  const { useUiStore } = uiFor(pane)
  const { pushToast } = toastFor(pane)
  const { selectSettingsScope } = settingsFor(pane)
  const { ensureDefaultModeFlags, resetDefaultModeFlags } = modesFor(pane)
  const { registerQueueView } = queueViewFor(pane)
  const { registerQueueAdoption, usePromptQueue } = queueFor(pane)
  const useChatStore = create<ChatState>((setRaw, getRaw, api) => {
    // 一页历史同步回放时，后续事件要读到前面事件的结果，但界面只需收到整页。
    // 草稿归当前 pane 所有，只在同步调用栈内生效，不跨网络等待或实时事件。
    let replayState: ChatState | undefined
    const get = () => replayState ?? getRaw()
    const set: SetState = (partial) => {
      if (!replayState) return setRaw(partial)
      const patch = typeof partial === 'function' ? partial(replayState) : partial
      replayState = { ...replayState, ...patch }
    }
    const replayPage: ReplayPage = (updates, opts) => {
      const stream = streamFor(pane)
      const current = getRaw()
      // 工具索引只复制一次。同步回放期间允许直接登记新调用，已发布的索引始终只读。
      replayState = { ...current, toolIndex: { ...current.toolIndex } }
      let meta: ReturnType<typeof replayUpdates>
      try {
        meta = replayUpdates(get, updates, opts)
        // 页尾分片也属于快照，不能等下一帧再写入已经切换的实时流。
        stream.flushStreamBuf(set, get)
      } catch (error) {
        replayState = undefined
        stream.clearStreamBuf()
        throw error
      }
      const page = replayState
      replayState = undefined
      // Prepending history may discover an older plan. Keep the newest snapshot,
      // including an explicit empty list that cleared the panel.
      if (current.historyLoadingMore && current.todos !== undefined) {
        page.todos = current.todos
        page.todoCounts = current.todoCounts
      }
      setRaw(page)
      return meta
    }
    bindStore(pane, getRaw, get, set, api.setState)
    registerHistoryFillStore(set, get)
    registerQueueView(get)
    registerQueueAdoption(row => {
      if (turnIsLive(get()) && get().currentPromptId !== row.id) set({ pendingRunningAdoption: row })
      else adoptTurn(set, get, row)
    })
    return {
      pane,
      entries: [],
      liveStream: null,
      currentStreamStartMs: undefined,
      lastCompletedTurn: undefined,
      conn: 'connecting',
      phaseText: '连接中…',
      statusText: '',
      newSessionPending: false,
      recapPendingFor: undefined,
      memoryCommandPending: undefined,
      recapCache: {},
      awaitingNext: false,
      hosts: [],
      mode: 'local',
      guestSessions: [],
      sessions: [],
      workspaces: [],
      workspaceLoading: false,
      workspaceRecentLimit: 50,
      workspaceRecentLoadingMore: false,
      workspaceRecentHasMore: false,
      // 本地记忆的展示模式偏好（默认 recent 分页；用户切到全量后记住）。
      workspaceListMode: loadStr(KEY.workspaceMode) === 'full' ? 'full' : 'recent',
      historyOpen: false,
      historyLoading: false,
      historyLoadedCount: 0,
      historyLoadedStart: undefined,
      historyHasMore: false,
      historyLoadingMore: false,
      historyPromptStarts: undefined,
      historyPromptPreviews: undefined,
      historyTurnIdx: 0,
      pending: [],
      layerErrors: {},
      xaiRequests: [],
      subagentIndex: {},
      pendingSubagentFinishes: {},
      subagentChildIndex: {},
      subagentViews: {},
      bgTaskIndex: {},
      topTasks: [],
      detachedTasks: [],
      detachedHintKey: null,
      runningProbeTaskIds: [],
      completedNotices: {},
      mcpServers: [],
      mcpVersion: 0,
      mcpInit: undefined,
      followUps: undefined,
      followUpsResponseId: undefined,
      models: [],
      workflowRuns: {},
      sessionInbox: [],
      selectedWorkflowRunId: undefined,
      setSelectedWorkflowRunId: (id) => set({ selectedWorkflowRunId: id }),
      goalReceivedAt: undefined,
      hooksVersion: 0,
      toolIndex: {},
      focusMode: 'prompt',
      selectedId: null,
      expandedGroups: new Set(),
      viewerEntryId: null,
      viewerTask: undefined,
      idleStatusLine: () => {
        const s = get()
        return s.statusText || s.phaseText
      },
      toggleTimestamps: () => {
        const show = useUiStore.getState().showTimestamps
        useUiStore.getState().toggleTimestamps()
        set({ statusText: show ? '时间戳: 关' : '时间戳: 开' })
      },
      scheduledTasks: [],
      openRewind: () => {
        // 访客只读：rewind 是写操作（会改会话与文件），不打开选择器。
        if (blockGuestWrite(get())) return
        const st = get()
        const command = historyShortcut(st)
        if (command === 'rewind') useUiStore.getState().openOverlay({ kind: 'rewind', scope: workspaceScope(st) })
        else if (st.sessionId && (command === 'fork' || command === 'tree')) {
          useUiStore.getState().openOverlay({ kind: 'branches', scope: workspaceScope(st), tab: command === 'tree' ? 'tree' : 'list', sessionId: st.sessionId })
        }
      },
      // Global Ctrl+C ladder (useScrollbackKeys): the Composer mirrors its
      // local draft length here; clearComposerDraft bumps the nonce the
      // Composer watches to clear its buffer.
      composerDraftLen: 0,
      composerClearNonce: 0,
      clearComposerDraft: () =>
        set((s) => ({ composerClearNonce: s.composerClearNonce + 1 })),
      cancelSubagentsPref: loadCancelSubagentsPref(),
      setCancelSubagentsPref: (stop) => {
        saveBool(CANCEL_SUBAGENTS_PREF_KEY, stop)
        set({ cancelSubagentsPref: stop })
      },
      hasRunningSubagent: () =>
        get().entries.some(
          (e) => e.kind === 'subagent' && e.running === true && !!e.subagentId,
        ),
      requestCancelTurn: async () => {
        const s = get()
        if (s.compaction) {
          try {
            await s.cancel()
          } catch (error) {
            if (get().compaction === s.compaction) pushToast(`取消压缩失败：${String(error)}`)
          }
          return
        }
        if (s.conn !== 'busy') return
        const pref = s.cancelSubagentsPref
        if (pref != null) {
          // Saved preference: act directly, never show the panel.
          await s.cancelTurn({ cancelSubagents: pref })
          return
        }
        if (s.hasRunningSubagent()) {
          // Running subagents + no preference → the panel decides.
          useUiStore.getState().setCancelPanelOpen(true)
          return
        }
        // Nothing to prompt about — cancel the turn directly.
        await s.cancelTurn({})
      },
      modeBanner: null,
      showModeBanner: (text) => set({ modeBanner: text }),
      clearModeBanner: () => set({ modeBanner: null }),
      planMode: false,

      // Host 回执和 goal_updated 事件共同更新目标状态。
      ...goalActions(set, get),
      ...memoryActions(set, get),
      openExtensions: (tab) => {
        if (canManageExtensions(get(), tab)) useUiStore.getState().openOverlay({ kind: 'extensions', tab })
      },
      openContentSearch: (query) =>
        useUiStore
          .getState()
          .openOverlay({ kind: 'content-search', prefill: query ?? '' }),

      // @ file picker engine state (TUI fuzzy file search) — the Composer
      // owns the open/change/close lifecycle; only the status event and the
      // lifecycle write it.

      init: () => initChat(set, get, api),
      ...hostActions(set, get),

      openHistory: async () => {
        const s = get()
        if (s.sessions.length === 0) {
          try {
            const { sessions } = await transport.listSessions()
            set({ sessions })
          } catch {
            /* ignore */
          }
        }
        set({ historyOpen: true })
      },

      closeHistory: () => set({ historyOpen: false }),

      /** 写入/清除某一层的错误（undefined = 清除该层）。 */
      setLayerError: (layer, err) =>
        set((s) => ({ layerErrors: { ...s.layerErrors, [layer]: err } })),
      /** 关闭顶栏的 hub/host 层错误提示（用户已确认该消息）。 */
      dismissNotice: () => set({ layerErrors: {} }),
      resendUndeliveredPrompt: (userId) => resendUndeliveredPrompt(set, get, userId),

      loadHistory: (sessionId, cwd, opts) => loadSessionHistory(set, get, replayPage, sessionId, cwd, opts),

      // ── 精简回放（lite）正文补全 ───────────────────────────────────────
      // 展开入口与占位行上的重试都收敛到这两个动作（实现在 historyFill.ts）。
      fillToolEntryDetail: (entryId) => fillEntryDetail(set, get, entryId),
      fillLiteToolBodies: (opts) => Promise.all(fillLiteWindow(set, get, opts)).then(() => {}),
      flushLiteFills: () => fillAllLiteTurns(set, get),

      // ── 会话完成提醒（非当前会话 turn 跑完）───────────────────────────
      // Live turn_completed 事件带 sessionId：别的会话跑完时置对勾 +
      // 系统通知（未授权则页面 toast）。同一会话 30s 窗口内不重复通知。
      ...noticeActions(set, get),
      continueSession: (sessionId, cwd, prepared) => loadContinueSession(set, get, sessionId, cwd, prepared),

      loadMoreHistory: (anchorId, chainedPages) =>
        loadOlderHistory(set, get, replayPage, anchorId, chainedPages),

      // 目录跳转（用户消息目录点击未加载轮）：循环加载直到目标轮，返回目标
      // 条目 id（滚动由 Scrollback 执行）。
      jumpToPrompt: (seq) => doJumpToPrompt(set, get, seq),

      ...livePollActions(set, get),
      handleEvent: (ev) => handleChatEvent(set, get, ev, replayState?.toolIndex),

      send: (text, blocks, opts) => sendPrompt(set, get, text, blocks, opts),

      /**
       * Append a LOCAL-ONLY scrollback entry (slash-command output, model-switch
       * markers, etc.) — rendered like a normal row but never sent to the agent.
       * Kind is limited to the entry kinds the scrollback renders as plain text.
       */
      appendLocalEntry: (entry) => {
        appendEntry(set, entry as EntryWithoutId)
      },

      /**
       * Cancel the running turn WITHOUT stopping subagents — the send-now
       * paths (Composer [发送现在] / double-Enter / Ctrl+Enter) cancel first
       * so the host accepts the next prompt, but a dispatched subagent must
       * keep working (TUI plain CancelTurn → cancelSubagents: false).
       */
      ...cancelActions(set, get),
      ...modeActions(set, get),
      ...replyActions(set, get),

      ...branchActions(set, get),
      ...sessionOperations(set, get),
      ...extensionActions(set, get),

      ...liveTaskActions(set, get),

      ...sessionActions(set, get),

      ...viewerActions(set, get),

      ...guestActions(set, get),
    }
  })

  let privateView: string | undefined
  useChatStore.subscribe((state, prev) => {
    const scope = extensionScope(state)
    if (privateView !== scope) {
      const hadView = privateView !== undefined
      privateView = scope
      const ui = useUiStore.getState()
      if (ui.overlay && ['extensions', 'goal-panel', 'workflow-panel', 'memory', 'plan-viewer', 'dsh-team'].includes(ui.overlay.kind)) ui.closeOverlay()
      const settings = feature(state, 'settings')
      resetDefaultModeFlags()
      selectSettingsScope(settings && scope, settings)
      if (settings) void ensureDefaultModeFlags()
      if (hadView) useChatStore.setState({ memoryListing: undefined, memoryError: undefined, memoryNotice: undefined,
        memoryCommandPending: undefined, memoryStatus: 'idle', mcpServers: [], mcpInit: undefined,
        ...(!extension(state, 'host.goal') && { goalState: undefined, goalReceivedAt: undefined }) })
    }
    const reset = state.hostId !== prev.hostId || state.selectedHostId !== prev.selectedHostId ||
      state.guestIdentity !== prev.guestIdentity || (state.sessionId && state.sessionId === prev.sessionId &&
        (state.cwd !== prev.cwd || viewRuntime(state) !== viewRuntime(prev)))
    if (reset || state.sessionId !== prev.sessionId || state.workspaceEpoch !== prev.workspaceEpoch) {
      usePromptQueue.getState().switchSession(state.sessionId, !!reset)
    }
    if (state.sessionId !== prev.sessionId) {
      // 在线订阅者面板上的「正在查看」列：只有本端会知道当前视图锚在哪个
      // 会话（hub 收到的是页面主动声明）。访客走 sendGuestSubscribe 那条
      // 带白名单校验的路径，这里只在管理员身份下上报。
      if (state.mode === 'hub' && state.guestIdentity == null) {
        transport.reportViewingSession(state.sessionId ?? null)
      }
    }
  })

  return { useChatStore }
})

export const { useChatStore } = chatFor()
