import type { StoreApi } from 'zustand'
import { transport } from '../../../api/client'
import { applyQueueChanged } from '../../promptQueue'
import { usePins } from '../../historyPins'
import type { ChatState, SetState } from '../types'
import {
  runtime,
  bufferHistoryWindowEvent,
  clearContinueSessionTimer,
  clearPeerSessionLoad,
} from '../globals'
import {
  applyToolDensityFromCache,
  ensureDefaultModeFlags,
  loadGlobalModeFlags,
  loadPlanModes,
  MODE_FLAGS_KEY,
  PLAN_FLAGS_KEY,
  saveModeFlags,
  savePlanMode,
} from '../modePersist'
import { applyModeFlags } from '../modeApply'
import { isPlanPermissionSignal, permissionOf } from '../modeView'
import { onUiSettingsChange, onUiSettingsReady } from '../../settings'
import {
  armSubagentTurnSettleFallback,
  clearSubagentSettleTimer,
  PARENT_TURN_ACTIVITY_TYPES,
  SUBAGENT_VIEW_ACTIVITY_TYPES,
  TURN_TERMINAL_TYPES,
} from '../turnLifecycle'
import { applySubagentViewEvent } from '../subagentView'
import { handleResyncRebuild } from '../resync'
import { resolvedPatch, syncPendingForSession, watchPending } from '../pending'
import { dropsForeignEvent } from '../events/attribution'
import { notifSessionId, type WireEvent } from '../events/wire'
import { negotiatedVersion } from '../runtimes'

/**
 * 状态栏 git 分支的补拉触发：聚焦 / 回到前台。
 *
 * 这里刻意没有定时器。分支变化由 agent 的 fs-watch 自己盯 `.git`（`x.ai/
 * fsnotify` 的 `GitMetaChanged` → `x.ai/git_head_changed`，host 在 initialize
 * 里声明了 `x.ai/gitHeadChanged`），事件到达即上屏；TUI 那个 5 秒 TTL 是
 * 进程内读路径的懒探盘，跨公网照抄只会变成每页每小时 720 次请求。
 *
 * 聚焦补一次覆盖真正会漏的场景：用户在外部终端 `git checkout` 后切回页面，
 * 而通知因 watcher 未覆盖该目录 / 被去重吞掉。
 */
function watchGitInfo(get: () => ChatState): () => void {
  const pull = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    void get().refreshGitInfo?.()
  }
  const onVis = () => {
    if (document.visibilityState === 'visible') pull()
  }
  window.addEventListener('focus', pull)
  document.addEventListener('visibilitychange', onVis)
  return () => {
    window.removeEventListener('focus', pull)
    document.removeEventListener('visibilitychange', onVis)
  }
}

export function initChat(
  set: SetState,
  get: () => ChatState,
  api: StoreApi<ChatState>,
): () => void {
    transport.setRuntimeVersionSource?.(hostId => negotiatedVersion(get(), hostId))
    const unsub = transport.onEvent((ev) => {
      const s = get()
      if (ev.type === 'local_sse_disconnected' && s.mode === 'local') {
        s.stopTopTaskPolling()
        set({ runtimeHost: undefined, workspaceEpoch: (s.workspaceEpoch ?? 0) + 1 })
        return
      }
      if (ev.type === 'client_request_resolved' && ev.requestId && !s.guestIdentity && ev.msgSeq == null &&
          ev.sessionId && ev.sessionId !== s.sessionId && (!ev.hostId || ev.hostId === s.hostId)) {
        set(resolvedPatch(s, ev.requestId, ev.receivedAt, ev.sessionId))
        return
      }
      // hub 慢消费者 resync：必须在下方 historyLoading 窗口过滤之前
      // 拦截——落进窗口缓冲的话，重放阶段（historyLoading 已落回
      // false）会再次触发重建，形成重建循环。防抖（重建进行中忽略
      // 新 resync）在 handleResyncRebuild 内。
      if ((ev.type === 'resync' || ev.type === 'live_gap') && s.sessionId && !s.guestIdentity) {
        void syncPendingForSession(s.sessionId, get, set, runtime.sessionSwitchGen)
      }
      if (ev.type === 'resync') {
        handleResyncRebuild(get)
        return
      }
      // 直播缺口（live_gap）：序号器已经认赔放行（大洞 / pending 上限），
      // 逐洞补拉不再指望得上——本机直连模式下 host 根本没有 /api/events
      // 补拉端点，hub 环里的洞也可能是 host 侧丢帧（hub 从未收到）而永远
      // 补不出来。唯一权威的恢复是重建：从 host 持久化历史重放最新一轮
      // （一次一页，成本低）。重建窗口的 live 事件由既有缓冲去重返放，
      // 不会重复渲染。无活动会话（没有可重建的视图）时按普通事件处理，
      // 保留滚动区那句警告。
      if (ev.type === 'live_gap') {
        // 重建在飞：这次重建已覆盖该洞，别再落进窗口缓冲——重放出来只会
        // 在刚重建好的时间线末尾多一行误导性的“刷新可从历史补全”。
        if (s.historyLoading || s.historyLoadingMore) return
        if (handleResyncRebuild(get)) return
      }
      // While switching to a historical session (historyLoading), the agent
      // re-streams the whole conversation as part of session/load (recap).
      // Drop those SSE events — loadHistory rebuilds the scrollback from
      // paginated updates instead. Status events still pass through.
      // Device and connection changes invalidate the in-flight history itself.
      const connectionEvent = ev.type === 'hello' || ev.type === 'ready' || ev.type === 'hub_conn' || ev.type === 'hosts_changed'
      if (s.historyLoading && !connectionEvent && ev.type !== 'commands_update') {
        // ...but NEVER swallow the active session's turn-terminal events:
        // switching to a busy session and having its `done` land inside
        // the historyLoading window would leave the composer stuck on
        // "Waiting for host…" forever (finalizeTurn never runs).
        // Same for client_request (permission / ask_user_question): a
        // pending that lands during the load/grace window must paint, or
        // the agent sits blocked until approvalTimeout with no UI.
        // session_load_finished: multi-tab peer rebuilds HTTP history
        // after another tab's session/load replay ends.
        const evSid = (ev as { sessionId?: string }).sessionId
        const isTurnEnd =
          ev.type === 'done' ||
          ev.type === 'turn_completed' ||
          ev.type === 'cancelled'
        // client_request (+ resolved): permission / ask_user_question cards
        // that land or clear during the load/grace window must update UI,
        // or multi-tab answers leave a zombie card / missed prompt.
        const isClientRequest =
          ev.type === 'client_request' || ev.type === 'client_request_resolved'
        const isSessionLoadBoundary =
          ev.type === 'session_load_started' ||
          ev.type === 'session_load_finished'
        // 状态栏分支：加载窗口里也要立刻吃 git_head_changed，fade-in
        // 时不能还挂着上一次 HEAD（回放缓冲没有时间戳，本就该放行）。
        const isGitHead = ev.type === 'git_head_changed'
        if (!isTurnEnd && !isClientRequest && !isSessionLoadBoundary && !isGitHead) {
          // 方案 A 窗口期缓冲：切 busy 会话时，快照拉取期间到达的
          // 本会话 live 内容事件（chunk/thought/user_chunk/…）不再
          // 直接丢弃——loadHistory 重建后按统一 epoch-ms 边界与稳定
          // 事件键去重回放。没有可比较时间戳的工具/计划/图片等事件也
          // 保留，不能静默丢失。终态 / client_request / 会话加载边界事件
          // 仍放行实时处理（见上）。
          if (evSid == null || evSid === s.sessionId) {
            bufferHistoryWindowEvent(ev)
          }
          return
        }
        // git_head_changed 走下方 isGlobalEvent：信封 sid 可能是
        // active-session 错标，payload.sessionId 才是权威归属。
        if (!isGitHead && evSid && evSid !== s.sessionId) return
        // Fall through: deliver this session's own turn-terminal /
        // client_request / session-load boundary event.
      }
      // Multi-session host: every session-scoped event carries sessionId.
      // Keep only events for the active session (hello/ready always pass —
      // they announce the session we are switching to; when sessionId is
      // undefined we are mid-switch and must not leak the old session's
      // events into the fresh scrollback).
      const evSid = (ev as { sessionId?: string }).sessionId
      // 子代理收口兜底取消（任务 2）：父会话自身的推进事件（chunk/
      // thought/tool/response_started/client_request/…）说明父回合仍在
      // 活动（子代理完成后父还会继续输出）——撤销待触发的延迟收口。
      // 子代理自身的通知（subagent_spawned/progress/finished）不算父
      // 推进，不取消。
      if (
        (evSid == null || evSid === s.sessionId) &&
        PARENT_TURN_ACTIVITY_TYPES.has(ev.type)
      ) {
        clearSubagentSettleTimer()
      }
      // 会话归属由 events/attribution.ts 统一判定（与事件分发层共用同一
      // 策略）：全局广播（GLOBAL_EVENT_TYPES：模式/会话列表/宿主/队列回退/
      // git 等）与「处理器要主动处理外来会话」的 kind 放行，其余外来会话
      // 事件在这里丢弃。此前本层维护的是另一份 ev.type 白名单，与 handler
      // 层的守卫对同一类事件（如 scheduled_task_*）给出相反结论。
      if (
        ev.type !== 'hello' &&
        ev.type !== 'ready' &&
        dropsForeignEvent(ev, s.sessionId)
      ) {
        // 子代理会话事件流：宿主按 withSid 广播所有会话的 session/update
        // 事件，子代理（child_session_id）的 chunk/thought/tool_call/… 也
        // 在内。命中 subagentChildIndex 的会话喂给该子代理的迷你 scrollback
        // 视图处理器（不进主 handleEvent，避免污染宿主 scrollback）——TUI
        // 按 sessionId 路由进 subagent_views 的等价实现。
        const foreignSid = notifSessionId(ev as WireEvent)
        if (foreignSid != null && s.subagentChildIndex[foreignSid] != null) {
          applySubagentViewEvent(set, foreignSid, ev)
          if (TURN_TERMINAL_TYPES.has(ev.type)) {
            // 主回合终态被归属到已知子代理 sid → 武装延迟收口（父回合
            // 自己的 done 可能永远不会来）。
            armSubagentTurnSettleFallback(set, get)
          } else if (SUBAGENT_VIEW_ACTIVITY_TYPES.has(ev.type)) {
            // 子代理后续活动（多回合子代理的下一回合）→ 撤消上一终态
            // 武装的兜底。
            clearSubagentSettleTimer()
          }
        } else if (ev.type === 'queue_changed') {
          // 非活跃普通会话的队列广播（切走期间 agent 已 pop 队首开跑）：
          // 喂给该会话的 stash——切回时镜像才是权威的，被收养的行绝不
          // 能仍显示 queued（收养渲染只发生在活跃会话，这里仅更新镜像）。
          applyQueueChanged(ev.params, foreignSid ?? undefined)
        }
        return
      }
      s.handleEvent(ev)
    })
    // Persist mode flags. Permission mode (ask/auto/always-approve) is
    // process-global on the agent side (client-scoped yolo_mode_changed
    // broadcast), so its copy is ONE global record shared by every
    // session — a hint for maybeReseed, not the live badge source.
    // Plan mode is per-session. Skipped while history is (re)building
    // so a mid-replay persist cannot clobber live-known flags.
    const unsubMode = api.subscribe((s, prev) => {
      if (s.historyLoading || s.historyLoadingMore) return
      if (s.permissionMode !== prev.permissionMode) {
        // Only persist a confirmed non-ask. Hello-ask paints ask —
        // writing that used to shadow config.toml on maybeReseed.
        // Explicit ask writes go through persistConfirmedPermission
        // (setMode / settings).
        if (permissionOf(s) !== 'ask') {
          saveModeFlags({ permissionMode: s.permissionMode })
        }
      }
      if (s.sessionId && s.planMode !== prev.planMode) {
        savePlanMode(s.sessionId, s.planMode)
      }
    })
    transport.connect()
    // 模式由 App 探测阶段（transport.detectMode）决定并 setConnectionMode：
    // - hub：拉 host 列表并自动选中（现状）；local 模式不调，锁定本机。
    const mode = transport.getConnectionMode()
    set({ mode })
    if (mode === 'hub') {
      void get().refreshHosts()
    } else {
      // 本地模式：清掉任何残留的 host 选择状态（hub 痕迹 / 旧版
      // capri-fe.host 残留），左上角固定显示 Localhost。
      set({
        hosts: [],
        selectedHostId: undefined,
        hostId: undefined,
        hostName: 'Localhost',
      })
    }
    // Prefetch `[ui]` permission default for maybeReseed / session/new.
    // Do not paint the composer badge from config — wait for the agent echo.
    // hub 模式交给 selectHost：settings 是 host 级的，host 选定之前那次预取
    // 只会赶上 setHost 的 abort 风暴（实测两次 ERR_ABORTED）。local 模式没有
    // host 选择这一步，这里自己取，并延到宏任务——StrictMode 的
    // setup→cleanup→setup 会在同步阶段 disconnect 一次，直接调用必被 abort
    // （与下面 pinsSyncTimer 同一个理由）。
    let uiPrefetchTimer: ReturnType<typeof setTimeout> | undefined
    if (mode !== 'hub') {
      uiPrefetchTimer = setTimeout(() => void ensureDefaultModeFlags(), 0)
    }
    // Live density flip: rematerialize tool rows when the density arrives
    // (history often replays before GET /api/settings) or when the user
    // changes it in /settings.
    onUiSettingsReady(() => applyToolDensityFromCache(set))
    const unsubUi = onUiSettingsChange(() => applyToolDensityFromCache(set))
    // 置顶/待办偏好从 hub 拉取并合并（localStorage 是离线缓存；host
    // 报过的 HUB_URL 是持久层，见 historyPins.ts）。无 hub 地址时跳过。
    // 延迟到宏任务：StrictMode 的 effect 双调用（setup → cleanup →
    // setup）会在同步阶段立刻 disconnect 一次，直接调用会被它 abort
    // （"[pins] hub 同步失败 AbortError"），延迟后只有最终的连接在飞。
    // id 必须留着在 cleanup 里清：否则首次挂载的定时器在 cleanup 之后
    // 照样触发（多同步一次），卸载场景更是在 transport.disconnect()
    // 之后触发，必然被 abort 并打一行控制台错误。
    const pinsSyncTimer = setTimeout(() => {
      void usePins.getState().syncPrefsFromHub()
    }, 0)
    // 多 Tab 同步：监听 storage 事件，当另一标签页（同源）切换了全局权限模式
    // （ask / auto / always-approve）或当前会话的 planMode 时，本标签页立即同步。
    const onStorage = (e: StorageEvent) => {
      if (e.key === MODE_FLAGS_KEY) {
        const flags = loadGlobalModeFlags()
        if (flags.permissionMode !== undefined) {
          applyModeFlags(set, { permissionMode: flags.permissionMode })
        } else {
          set({ permissionMode: undefined })
        }
      } else if (e.key === PLAN_FLAGS_KEY) {
        const curSid = get().sessionId
        if (curSid) {
          const planModes = loadPlanModes()
          const shouldBePlan = planModes[curSid]
          if (typeof shouldBePlan === 'boolean' && shouldBePlan !== get().planMode) {
            set({
              planMode: shouldBePlan,
              ...(shouldBePlan || !isPlanPermissionSignal(get().permissionMode)
                ? {}
                : { permissionMode: undefined }),
            })
          }
        }
      }
    }
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', onStorage)
    }
    const unsubGitInfo = watchGitInfo(get)
    const unsubscribePending = watchPending(get, set, api.subscribe)
    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('storage', onStorage)
      }
      unsubscribePending()
      unsubGitInfo()
      clearTimeout(pinsSyncTimer)
      clearTimeout(uiPrefetchTimer)
      unsub()
      unsubMode()
      unsubUi()
      clearContinueSessionTimer()
      clearPeerSessionLoad()
      get().stopTopTaskPolling()
      set({ runtimeHost: undefined, workspaceEpoch: (get().workspaceEpoch ?? 0) + 1 })
      transport.setRuntimeVersionSource?.(undefined)
      transport.disconnect()
    }
  }
