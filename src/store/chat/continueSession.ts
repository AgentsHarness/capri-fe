import { extension } from './extensions'
import { transport } from '../../api/client'
import { CAPABILITY_SINCE } from '../../api/types/session.generated'
import { usePromptQueue } from '../promptQueue'
import type { ChatState, SetState } from './types'
import {
  clearContinueSessionTimer,
  clearHistoryWindowBuffer,
  clearPeerSessionLoad,
  captureAsyncScope,
  isAsyncScopeCurrent,
  runtime,
} from './globals'
import { syncPendingForSession } from './pending'
import { replayHistoryWindowBuffer } from './loadHistory'
import { permissionSeedMeta, restorePlanMode } from './modePersist'
import { sessionModesPatch } from './modeApply'
import { applySessionModelState, parseConfigOptions } from './model'
import { buildSessionRowIndex } from './sessionRows'
import { activityAccess } from './activity'
import { hasLiveRunningWork } from './topTasks'
export type PreparedSession = {
  loaded: Awaited<ReturnType<typeof transport.sessionResume>>
  page: Awaited<ReturnType<typeof transport.loadSessionHistory>>
}

export async function resumeTarget(get: () => ChatState, sessionId: string, cwd: string) {
  const scope = captureAsyncScope(get)
  const epoch = get().workspaceEpoch
  const meta = extension({ ...get(), sessionId }, 'grok.mode') ? permissionSeedMeta({ permissionMode: get().permissionMode }) : undefined
  try {
    return await transport.sessionResume({ sessionId, cwd, ...(meta ? { meta } : {}) })
  } catch (error) {
    if (!isAsyncScopeCurrent(get, scope) || epoch !== get().workspaceEpoch || get().guestIdentity) throw error
    return transport.loadSession(sessionId, cwd, { noReplay: true, ...meta })
  }
}

export async function continueSession(
  set: SetState,
  get: () => ChatState,
  sessionId: string,
  cwd: string,
  prepared?: PreparedSession,
): Promise<void> {
    if (get().historyLoading || get().historyLoadingMore) return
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
    // 新会话的加载态，不等 loadSession 的 HTTP 往返（旧实现要等返回才
    // 锚定，点击后行高亮有明显延迟）。加载失败时停留在该选中态并显示
    // 失败（下方 catch 收口为 historyLoadError，scrollback 中央转"加载
    // 失败"）。
    set({
      historyOpen: false,
      compaction: undefined,
      modelCatalogScope: undefined, modelWriting: undefined, pendingModel: undefined,
      currentModelId: undefined, modelName: undefined, reasoningEffort: undefined, models: [],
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
    // load 响应 models 的应用 + effort 兜底（立即应用与宽限窗口重放共用）：
    // agent 的 session/load 会把会话持久化的模型 id 映射到当前 catalog 键
    // （如 deepseek-v4-flash → deepseek-v4-flash-go），响应 models 通常不带
    // reasoningEffort —— applySessionModelState 会回落到新模型的默认档（如
    // low），静默覆盖用户原选的 max。wire 缺 effort 时从单行投影恢复：
    // live 行带 effort 就用 live，否则回退 workspace 摘要（agent summary 的
    // reasoning_effort，持久化的是用户真实选择）。
    const applyLoadedModels = (models: unknown) => {
      const raw = models as Record<string, unknown> | undefined
      const hasWireEffort =
        (raw?.reasoningEffort != null &&
          typeof raw.reasoningEffort === 'string' &&
          raw.reasoningEffort.trim() !== '') ||
        (raw?.reasoning_effort != null &&
          typeof raw.reasoning_effort === 'string' &&
          raw.reasoning_effort.trim() !== '')
      const snap = applySessionModelState(models, undefined)
      if (!hasWireEffort) {
        const row = buildSessionRowIndex(get().sessions, get().workspaces).get(sessionId)
        if (row?.reasoningEffort && row.reasoningEffort.trim()) {
          snap.reasoningEffort = row.reasoningEffort.trim()
        }
      }
      return snap
    }
    // 并行快照的句柄提级到 try 外：失败收口（catch）要等它收尾，
    // 避免并行中已回放的内容覆盖「加载失败」态。
    let historyP: Promise<void> | undefined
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
        if (loaded.runtimeId) {
          const runtimeId = loaded.runtimeId
          const rows = get().sessions
          const existing = rows.find((row) => row.sessionId === sessionId)
          if (existing?.runtimeId !== runtimeId) {
            set({ sessions: existing
              ? rows.map((row) => row === existing ? { ...row, runtimeId } : row)
              : [...rows, { sessionId, cwd, runtimeId }] })
          }
        }
        return loaded
      })
      // 运行中任务必须先于历史回放落地（replayUpdates 跳过仍在跑任务的
      // started 行）：作为 awaitBeforeReplay 传给 loadHistory，与快照的
      // 网络往返重叠，回放应用仍严格等它完成。
      // A new provider needs the resident session before its registry is
      // authoritative. Legacy probes still overlap resume and history.
      const tasksP = activityAccess(get()).snapshot || prepared || get().runtimes?.some(info => (info.capabilityVersion ?? 0) >= CAPABILITY_SINCE.taskList)
        ? resumeP.then(() => current() && epoch === get().workspaceEpoch ? get().prefetchRunningTasks(sessionId, cwd) : [], () => [])
        : get().prefetchRunningTasks(sessionId, cwd)
      historyP = get().loadHistory(sessionId, cwd, { awaitBeforeReplay: tasksP, ...(prepared && { page: prepared.page }) })

      const loaded = await resumeP
      // The user may have switched host / opened another session while we
      // were loading — never write this session's data into that view.
      if (!current()) return
      // Apply the snapshot before replaying buffered events. A live terminal
      // during the history load wins over the older resume reply.
      if (loaded.compacting) set({ compaction: { sessionId }, statusText: '正在压缩上下文…' })
      if (loaded.models != null || loaded.modes != null || loaded.configOptions != null) {
        const modelSnap = applyLoadedModels(loaded.models)
        // configOptions 是本次 load/resume 的权威选择（模型 + 档位）；models
        // 的 effort 只是各模型默认档。逐字段覆盖，避免数组没带某个 selector
        // 时把 modelSnap 已算好的值抹掉。
        const cfg = parseConfigOptions(loaded.configOptions)
        set({
          ...modelSnap,
          ...(cfg.modelName ? { modelName: cfg.modelName, currentModelId: cfg.modelId } : {}),
          ...(cfg.reasoningEffort ? { reasoningEffort: cfg.reasoningEffort } : {}),
          ...(loaded.modes != null ? { modes: loaded.modes } : {}),
          // Same extraction as hello/ready: the load response's `modes`
          // (SessionModeState, currentModeId + availableModes) restores
          // the plan/permission flags — without it a plan-mode session
          // resumes showing Normal until the next mode change.
          ...(loaded.modes != null ? (sessionModesPatch(get, loaded.modes) ?? {}) : {}),
        })
      }
      // Anchor sessionId before history so live events for this session are
      // accepted once historyLoading drops (multi-session filter). The ready
      // event's cwd may land in the drop window below, so set it here too.
      set({ sessionId, cwd })
      // Restored sessions may live in a different workspace — refresh the
      // git branch/worktree state instead of waiting on the ready event.
      void get().refreshGitInfo()
      // Probe the still-running set BEFORE history replay: replayUpdates
      // skips the "Task started" row of any task that is still running
      // (that state lives in the top task strip only — see replayUpdates).
      // Probing first closes the window where the newest page would
      // otherwise render a dangling started row with no completion.
      // 已与 resume / 快照 fetch 并行发出（见上方），快照回放内等待其完成。
      await historyP
      if (!current()) return
      // 权限模式是进程级全局状态（跟随 agent 广播），store 中即最新值，
      // 无需按会话恢复；plan 按会话从副本补充（权威是 replay 的
      // current_mode_update）。
      set({ ...restorePlanMode(sessionId) })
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
      void syncPendingForSession(sessionId, get, set, myGen)
      // Grace window: session/load recap events stream over SSE and may still
      // be in flight (SSE and fetch are separate channels) — keep dropping
      // them briefly before reopening the live pipeline.
      set({ historyLoading: true })
      runtime.continueSessionTimer = setTimeout(() => {
        runtime.continueSessionTimer = null
        // Another switch happened inside the grace window: do NOT re-anchor
        // this (now stale) session's snapshot.
        if (!current()) {
          if (prepared && isAsyncScopeCurrent(get, scope)) set({ historyLoading: false })
          return
        }
        // Re-apply the load response's SessionModelState — a stale hello
        // (EventSource reconnect) or the load's own ready may have raced
        // in with process-global models while historyLoading; the HTTP
        // response is the authority for the restored session.
        if (loaded.models != null || loaded.configOptions != null) {
          const modelSnap = applyLoadedModels(loaded.models)
          const cfg = parseConfigOptions(loaded.configOptions)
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
          set({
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
        replayHistoryWindowBuffer(get)
      }, 500)
    } catch (e) {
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
