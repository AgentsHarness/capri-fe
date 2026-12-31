import type { Transport } from '../../api/client'
import { paneOf } from '../paneScope'
import { currentExtension, feature } from './extensions'
import { queueFor } from '../promptQueue'
import type { ChatState, SetState } from './types'
import { globalsFor, captureAsyncScope, isAsyncScopeCurrent } from './globals'
import { syncPendingForSession } from './pending'
import { pruneSnapshotWindowKeys, replayHistoryWindowBuffer, type SnapshotTools } from './loadHistory'
import { modesFor, permissionSeedMeta, sessionModeFlags } from './modePersist'
import { sessionModesPatch } from './modeApply'
import { isKnownPermissionMode, normalizePermissionMode, type PermissionMode } from './modeView'
import { applySessionModelState, parseConfigOptions } from './model'
import { currentRuntime, soleRuntime, viewRuntime } from './runtimes'
import { restoreRuntimeMode } from './runtimeModes'
import { buildSessionRowIndex } from './sessionRows'
import { hasLiveRunningWork } from './topTasks'
import { markSessionInUse, sessionInUse, workspaceScope } from './workspace'
export type PreparedSession = {
  loaded: Awaited<ReturnType<Transport['sessionResume']>> & { seededPermission?: PermissionMode }
  page: Awaited<ReturnType<Transport['loadSessionHistory']>>
}

export async function resumeTarget(get: () => ChatState, sessionId: string, cwd: string): Promise<PreparedSession['loaded']> {
  const { transport } = paneOf(get)
  const { ensureDefaultModeFlags, restoreModeFlags } = modesFor(get)
  const state = get()
  const mode = feature({ ...state, sessionId }, 'mode')
  if (!mode) {
    const retryWriter = sessionId === state.sessionId && cwd === state.cwd && sessionInUse(state)
    return transport.sessionResume({ sessionId, cwd, ...(retryWriter && { meta: { capriRetryWriter: true } }) })
  }

  // hello 的 ask 可能只是初始快照。优先使用实时权限和已确认的选择，
  // 仅在两者缺失时等待当前运行时的默认配置，显式 Normal 也算选择。
  const saved = restoreModeFlags()
  let meta = permissionSeedMeta(state) ?? permissionSeedMeta(saved)
  if (!meta && !saved.confirmedAsk && feature(state, 'mode')) {
    const current = currentExtension(get, mode.key)
    const defaults = await ensureDefaultModeFlags()
    if (!current()) throw new Error('恢复会话时运行时已切换')
    meta = permissionSeedMeta(get()) ?? permissionSeedMeta(sessionModeFlags(restoreModeFlags(), defaults))
  }
  const loaded = await transport.sessionResume({ sessionId, cwd, ...(meta ? { meta } : {}) })
  // busy 只聚焦，host 没有把 _meta 交给 agent。正常恢复成功才采用本次种子。
  if (loaded.busy || !meta) return loaded
  return { ...loaded, seededPermission: meta.yoloMode ? 'always-approve' : 'auto' }
}

export async function continueSession(
  set: SetState,
  get: () => ChatState,
  sessionId: string,
  cwd: string,
  prepared?: PreparedSession,
): Promise<void> {
  const { clearContinueSessionTimer, clearHistoryWindowBuffer, clearPeerSessionLoad, runtime } = globalsFor(get)
  const { transport } = paneOf(get)
  const { usePromptQueue } = queueFor(get)
  const { currentReseedGen, savePlanMode } = modesFor(get)
    if (get().hostUpgradeRequired || get().historyLoading || get().historyLoadingMore) return
    get().stopTopTaskPolling()
    // A previous session's grace-window callback must never fire after we
    // start switching again (it would re-anchor the OLD session's snapshot).
    clearContinueSessionTimer()
    // We are the load initiator — never treat our own session_load_* as a
    // peer rebuild (would double loadHistory).
    clearPeerSessionLoad()
    // 换会话：丢弃上一会话窗口期的缓冲残留（旧会话的事件绝不能在新
    // 会话的快照回放里误渲染；loadHistory 会重建，无需保留）。
    clearHistoryWindowBuffer()
    // Keep the read-only card mounted until the same session confirms access.
    const retryWriter = sessionId === get().sessionId && cwd === get().cwd && sessionInUse(get())
    // Invalidate in-flight async results from a previous switch.
    const myGen = ++runtime.sessionSwitchGen
    const scope = captureAsyncScope(get, sessionId, cwd)
    const epoch = get().workspaceEpoch
    const current = () => isAsyncScopeCurrent(get, scope) && (!prepared || epoch === get().workspaceEpoch)
    // 先声明「本页正在看这个会话」，再发起 resume / 历史加载：宿主的上行
    // 裁剪按 hub 下发的观看集合决定，声明早一拍，正在输出的会话就能尽早
    // 从 trimmed 占位恢复成真实正文；晚到的这段由快照重建兜住。
    if (get().mode === 'hub' && get().guestIdentity == null) {
      transport.reportViewingSession(sessionId)
    }
    // The prompt queue is per-session: swap the active queue to the
    // target session's NOW (stash the current session's queue under its
    // id, restore the target's) — before any async work, so neither the
    // old session's queue can auto-send here nor its rows show in the
    // panel during the switch. The session-tracking subscription makes
    // the same call idempotently when sessionId is re-anchored below.
    usePromptQueue.getState().switchSession(sessionId)
    // Opening the session clears its completion notice.
    get().clearCompletedNotice(sessionId)
    // 立即选中：同步锚定目标会话——列表行马上高亮"当前"、视图即刻切到
    // 新会话的加载态，不等 resume 的 HTTP 往返（旧实现要等返回才
    // 锚定，点击后行高亮有明显延迟）。加载失败时停留在该选中态并显示
    // 失败（下方 catch 收口为 historyLoadError，scrollback 中央转"加载
    // 失败"）。
    const state = get()
    const row = buildSessionRowIndex(state.sessions, state.workspaces).get(sessionId)
    const sameHost = (!state.selectedHostId || state.selectedHostId === state.hostId) &&
      (!state.runtimeHost || state.runtimeHost === state.hostId)
    const saved = !state.guestIdentity && sameHost && row?.cwd === cwd ? row : undefined
    set({
      sessionInUseScope: retryWriter ? workspaceScope(state) : undefined,
      historyOpen: false,
      draftActive: false,
      newSessionPending: false,
      emptyWorktreeBusy: false,
      runtimeModeSnapshot: undefined,
      compaction: undefined,
      modelCatalogScope: undefined, modelDeferred: undefined, modelWriting: undefined, pendingMode: undefined, modeWriting: undefined, pendingModel: undefined,
      currentModelId: saved?.currentModelId, modelName: saved?.currentModelId,
      reasoningEffort: saved?.currentModelId ? saved.reasoningEffort : undefined, models: [],
      statusText: '',
      historyLoading: true,
      sessionId,
      cwd,
      historyLoadError: undefined,
      entries: [],
      pending: [],
      xaiRequests: [],
      // 交接暂存属于上一个会话的在飞回合，切走即弃。
      pendingRunningAdoption: undefined,
      // 状态栏分支属会话态：换会话即清，旧会话的 ⎇ 不能挂在新会话视图上
      // （下方 refreshGitInfo 回来后由本会话的 git-info 重新填充）。
      gitInfo: undefined,
      // 运行态是**会话级**状态，必须在换锚点这一刻清掉：syncLiveTasks 对空
      // 注册表直接返回（见其注释：空表不权威，不能据缺失结算），所以只靠
      // 下一次轮询收敛不了——切到一条没有任务的会话时，上一条会话的顶栏行
      // 会永久留着（"Task 串对话了"）。
      // 清空是安全的：紧随其后的 prefetchRunningTasks 会把**本**会话的注册表
      // 重新填进来，且它在回放之前落地（replayUpdates 靠它跳过悬空的
      // started 行）。子代理/任务的索引与视图由紧随的 loadHistory 随条目
      // 重建一并清空，不在这里重复。
      topTasks: [],
      detachedTasks: [],
      detachedHintKey: null,
      runningProbeTaskIds: [], activityFinished: undefined,
      viewerTask: undefined, viewerEntryId: null, subagentViews: {}, subagentChildIndex: {},
      subagentIndex: {}, pendingSubagentFinishes: {}, bgTaskIndex: {},
    })
    // resume 已将会话归属写入名册。只有归属运行时明确允许时，持久化的
    // 档位才能跨模型 ID 映射，覆盖新目录中的默认档。显式空串表示清空。
    const applyLoadedModels = (models: unknown, runtimeId?: string) => {
      const snap = applySessionModelState(models)
      const raw = models as Record<string, unknown> | undefined
      if (typeof (raw?.reasoningEffort ?? raw?.reasoning_effort) === 'string') return snap
      const owner = currentRuntime(get())
      const ownerId = runtimeId || owner?.id
      const sameOwner = !ownerId || !saved?.runtimeId || ownerId === saved.runtimeId
      const sameModel = !!snap.currentModelId && snap.currentModelId === saved?.currentModelId
      const canRemap = owner?.capabilities.restoreSavedEffort === true && owner.id === ownerId
      const savedEffort = saved?.reasoningEffort?.trim()
      if (sameOwner && savedEffort && (sameModel || canRemap)) snap.reasoningEffort = savedEffort
      return snap
    }
    // 并行快照的句柄提级到 try 外：失败收口（catch）要等它收尾，
    // 避免并行中已回放的内容覆盖「加载失败」态。
    let historyP: Promise<void> | undefined
    const snapshotTools: SnapshotTools = new Map()
    try {
      // 1) Make this session the active one (session/load or focus-if-busy);
      // 2) load its tail. Models come from the HTTP response — more reliable
      // than waiting for the SSE ready event, which can race historyLoading.
      // Permission mode is process-global on the agent side, but
      // session/resume|load rebuilds the agent session actor (host idle-unload
      // uses session/close), and a fresh actor does not inherit the global
      // mode. Re-seed the current global mode on every resume/load so the
      // agent actor matches the composer badge.
      const resumeP = (prepared ? Promise.resolve(prepared.loaded) : resumeTarget(get, sessionId, cwd)).then(loaded => {
        if (!current() || epoch !== get().workspaceEpoch) return loaded
        if (retryWriter) set({ sessionInUseScope: undefined })
        if (loaded.runtimeId) {
          const runtimeId = loaded.runtimeId
          // 手动重开同一会话不会触发 sessionId 变更，成功回执已确认本次连接的归属。
          if (state.recovery?.reattach && get().recovery === state.recovery &&
              state.sessionId === sessionId && state.cwd === cwd && (state.recovery.runtimeId || viewRuntime(state)) === runtimeId) {
            set({ recovery: undefined })
          }
          if (saved?.runtimeId && saved.runtimeId !== runtimeId) {
            set({ currentModelId: undefined, modelName: undefined, reasoningEffort: undefined })
          }
          const rows = get().sessions
          const existing = rows.find((row) => row.sessionId === sessionId)
          if (existing?.runtimeId !== runtimeId) {
            set({ sessions: existing
              ? rows.map((row) => row === existing ? { ...row, runtimeId } : row)
              : [...rows, { sessionId, cwd, runtimeId }] })
          }
        }
        return loaded
      }, error => {
        // The archive can still be replayed when the runtime refuses a writer.
        if (current() && epoch === get().workspaceEpoch && markSessionInUse(get(), set, error)) return null
        throw error
      })
      // 运行中任务必须先于历史回放落地（replayUpdates 跳过仍在跑任务的
      // started 行）：作为 awaitBeforeReplay 传给 loadHistory，与快照的
      // 网络往返重叠，回放应用仍严格等它完成。
      // The registry is authoritative only after the runtime owns the session.
      const tasksP = resumeP.then(loaded => loaded && current() && epoch === get().workspaceEpoch ? get().prefetchRunningTasks(sessionId, cwd) : [], () => [])
      historyP = get().loadHistory(sessionId, cwd, {
        resume: resumeP, awaitBeforeReplay: tasksP, snapshotTools,
        ...(prepared && { page: prepared.page }),
      })

      const loaded = await resumeP
      if (loaded === null) {
        await historyP
        snapshotTools.clear()
        if (current() && epoch === get().workspaceEpoch) {
          clearHistoryWindowBuffer()
          set({ historyLoading: false, turnStartedAt: undefined, currentPromptId: undefined, awaitingNext: false })
        }
        return
      }
      // The user may have switched host / opened another session while we
      // were loading — never write this session's data into that view.
      if (!current()) {
        snapshotTools.clear()
        return
      }
      // Apply the snapshot before replaying buffered events. A live terminal
      // during the history load wins over the older resume reply.
      if (loaded.compacting) set({ compaction: { sessionId }, statusText: '正在压缩上下文…' })
      // A search hit may have no runtime binding yet. A ready event that
      // raced resume then belongs to the provisional scope, not the new one.
      const now = get()
      const snapshot = now.runtimeModeSnapshot
      const acceptModes = epoch === now.workspaceEpoch && (now.runtimeModeRevision === state.runtimeModeRevision ||
        (!!snapshot && snapshot.scope !== workspaceScope(now)))
      const flags = (acceptModes && sessionModesPatch(get, loaded.modes)) || {}
      // loadHistory 会在回放结束时读取 Plan 副本，先更新它，避免旧值覆盖本次快照。
      if (flags.planMode !== undefined) savePlanMode(sessionId, flags.planMode)
      if (acceptModes && !flags.permissionMode && loaded.seededPermission && feature(get(), 'mode')) {
        flags.permissionMode = loaded.seededPermission
      }
      if (get().permissionMode !== state.permissionMode) delete flags.permissionMode
      set({ sessionId, cwd, modelDeferred: loaded.deferred, ...flags })
      if (acceptModes) {
        restoreRuntimeMode(get, set, loaded.modes)
      }
      if (loaded.models != null || loaded.modes != null || loaded.configOptions != null) {
        const modelSnap = applyLoadedModels(loaded.models, loaded.runtimeId)
        // configOptions 是本次 load/resume 的权威选择（模型 + 档位）；models
        // 的 effort 只是各模型默认档。逐字段覆盖，避免数组没带某个 selector
        // 时把 modelSnap 已算好的值抹掉。
        const cfg = parseConfigOptions(loaded.configOptions, modelSnap)
        set({
          ...modelSnap,
          ...(cfg.modelName ? { modelName: cfg.modelName, currentModelId: cfg.modelId } : {}),
          ...(cfg.reasoningEffort ? { reasoningEffort: cfg.reasoningEffort } : {}),
          ...(loaded.modes != null ? { modes: loaded.modes } : {}),
        })
      }
      // Restored sessions may live in a different workspace — refresh the
      // git branch/worktree state instead of waiting on the ready event.
      void get().refreshGitInfo()
      // Probe the still-running set BEFORE history replay: replayUpdates
      // skips the "Task started" row of any task that is still running
      // (that state lives in the top task strip only — see replayUpdates).
      // Probing first closes the window where the newest page would
      // otherwise render a dangling started row with no completion.
      // resume 确认归属后发出探测，快照回放内等待其完成。
      await historyP
      if (!current()) {
        snapshotTools.clear()
        return
      }
      // 回放可能含切模型前的旧窗口，结束后用运行时快照校正。
      void get().refreshSessionStats('ensure')
      void tasksP.then(rows => {
        if (!current() || epoch !== get().workspaceEpoch) return
        get().applyRunningSubagents(rows)
        if (hasLiveRunningWork(get())) get().startTopTaskPolling(sessionId, cwd)
      })
      // Rehydrate pending permission / ask_user_question cards for THIS
      // session. Live client_request SSE while another session was active
      // was filtered out at init — without this pull, the agent stays
      // blocked with an empty UI until the host's 15min approval timeout.
      // Grok 的 resume 经常只带模型。复用审批同步的 status 补齐进程权限，
      // 只接收同一运行时的快照，且不能覆盖恢复期间更新的权限。
      const gen = currentReseedGen()
      void syncPendingForSession(sessionId, get, set, myGen, status => {
        const now = get()
        if (flags.permissionMode || now.runtimeModeSnapshot?.permission || !feature(now, 'mode') || gen !== currentReseedGen() ||
            now.permissionMode !== state.permissionMode) return
        const owner = status.defaultRuntimeId || soleRuntime(now.runtimes)
        if (owner === currentRuntime(now)?.id && isKnownPermissionMode(status.permissionMode)) {
          set({ permissionMode: normalizePermissionMode(status.permissionMode) })
        }
      })
      const finishResume = () => {
        runtime.continueSessionTimer = null
        // Another switch happened inside the grace window: do NOT re-anchor
        // this (now stale) session's snapshot.
        if (!current()) {
          snapshotTools.clear()
          if (prepared && isAsyncScopeCurrent(get, scope)) set({ historyLoading: false })
          return
        }
        // Re-apply the load response's SessionModelState — a stale hello
        // (EventSource reconnect) or the load's own ready may have raced
        // in with process-global models while historyLoading; the HTTP
        // response is the authority for the restored session.
        if (loaded.models != null || loaded.configOptions != null) {
          const modelSnap = applyLoadedModels(loaded.models, loaded.runtimeId)
          const cfg = parseConfigOptions(loaded.configOptions, modelSnap)
          set({
            ...modelSnap,
            ...(cfg.modelName ? { modelName: cfg.modelName, currentModelId: cfg.modelId } : {}),
            ...(cfg.reasoningEffort ? { reasoningEffort: cfg.reasoningEffort } : {}),
          })
        }
        // Focusing an in-flight session: busy SSE was likely dropped while
        // historyLoading; restore spinner from the HTTP busy flag.
        if (get().compaction || loaded.compacting) {
          set({ historyLoading: false, conn: 'ready', phaseText: get().compaction ? 'Compacting…' : '就绪' })
        } else if (loaded.busy) {
          // Anchor the turn timer so the composer shows "Worked for Xs"
          // instead of a dead spinner. Busy SSE was likely dropped while
          // historyLoading; turnStartedAt keeps the elapsed clock live.
          // Same local-streaming guard as hello: if THIS frontend is
          // already streaming a turn (reconnect mid-turn), keep its live
          // status text instead of the generic host wait.
          // Preserve the REAL turn start that loadHistory just restored
          // from the envelope meta (in-flight turn) — the ?? only anchors
          // at now when the replay had nothing to restore, matching the
          // hello/busy handlers; an unconditional Date.now() here would
          // restart the composer's total-turn timer from zero.
          const hasLocalStreaming =
            get().openThoughtId != null || get().openAssistantId != null
          set({
            historyLoading: false,
            conn: 'busy',
            phaseText: hasLocalStreaming ? get().phaseText : 'Waiting for host…',
            awaitingNext: false,
            sessionId,
            turnStartedAt: get().turnStartedAt ?? Date.now(),
          })
        } else {
          // Idle resume: queued rows are agent-owned (the agent drains
          // them itself at turn end) or FE-owned degraded rows that send
          // manually (双 Enter / [发送现在]) — no auto-send on resume.
          // The queue count is shown in the status line as a hint only.
          const queued = usePromptQueue.getState().queue.length
          const turn = get().lastCompletedTurn
          const sourceTurnId = loaded.predictionTurnId
          const catchUp = currentRuntime(get())?.capabilities.inputPrediction === true && sourceTurnId && !queued && turn && !turn.prediction
          set({
            ...(catchUp ? { lastCompletedTurn: { ...turn, prediction: { sourceTurnId, catchUp: true } } } : {}),
            historyLoading: false,
            statusText: queued > 0
              ? `已切换到会话 ${sessionId.slice(0, 8)}，${queued} 条排队消息（双 Enter 发送）`
              : `已切换到会话 ${sessionId.slice(0, 8)}，可继续对话`,
            sessionId,
            awaitingNext: false,
          })
        }
        // 方案 A：grace window 期间（快照后 500ms）缓冲的 live 内容
        // 事件在此回放——loadHistory 已回放过快照重建前的事件，这里
        // 补上窗口尾巴（resume 无重放，缓冲里只有真实 live 事件）。
        replayHistoryWindowBuffer(get, snapshotTools)
        snapshotTools.clear()
        pruneSnapshotWindowKeys(runtime.historySnapEventKeys)
      }
      // A read-only native archive never emits a session/load recap. Once the
      // history is visible the first Enter must go to the restored thread.
      if (currentRuntime(get())?.capabilities.sessionArchive) {
        finishResume()
      } else {
        set({ historyLoading: true })
        runtime.continueSessionTimer = setTimeout(finishResume, 500)
      }
    } catch (e) {
      snapshotTools.clear()
      if (!current()) return
      // 并行请求可能仍在飞：先等快照/探活收尾（内部错误已各自收口，
      // 成功则已回放内容），下面的失败收口再统一覆盖——否则它们的
      // 回放结果会在失败态落下之后才写入，覆盖「加载失败」。
      await historyP?.catch(() => {})
      if (!current()) return
      const msg = e instanceof Error ? e.message : String(e)
      // 加载失败：从加载态收口为失败态——scrollback 中央加载提示转为
      // "加载失败 + 原因"（historyLoadError，见 Scrollback 覆盖层），
      // 列表保持已选中的行（sessionId 已在入口同步锚定，再点一次即重试）。
      // 复位回合状态：旧会话的忙态/turnStartedAt 绝不能留在已选中的
      // 会话上（turnIsLive 误判 → 第一条消息错误排队）。
      set({
        historyLoading: false,
        historyLoadingMore: false,
        conn: 'ready',
        phaseText: '加载失败',
        historyLoadError: msg,
        entries: [],
        turnStartedAt: undefined,
        currentPromptId: undefined,
        pendingRunningAdoption: undefined,
        genRate: undefined,
        awaitingNext: false,
        openAssistantId: undefined,
        openThoughtId: undefined,
        currentStreamStartMs: undefined,
        liveStream: null,
      })
    }
  }
