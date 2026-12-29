import { elicitationFor } from '../../mcpElicitWait'
import { paneOf } from '../../paneScope'
import type { StoreApi } from 'zustand'
import { initialPaneView } from '../../../lib/splitPane'
import { queueFor } from '../../promptQueue'
import { streamFor } from '../stream'
import { usePins } from '../../historyPins'
import type { ChatState, SetState } from '../types'
import { globalsFor } from '../globals'
import { modesFor, applyDensityDefaults, MODE_FLAGS_KEY, PLAN_FLAGS_KEY } from '../modePersist'
import { applyModeFlags } from '../modeApply'
import { currentRuntime } from '../runtimes'
import { isPlanPermissionSignal, permissionOf } from '../modeView'
import { watchNativePreferences } from '../nativePreferences'
import { densityForRank } from '../../settings'
import {
  turnTimersFor,
  PARENT_TURN_ACTIVITY_TYPES,
  SUBAGENT_VIEW_ACTIVITY_TYPES,
  TURN_TERMINAL_TYPES,
} from '../turnLifecycle'
import { applySubagentViewEvent } from '../subagentView'
import { handleResyncRebuild } from '../resync'
import { watchRecovery } from '../recovery'
import { seedSessionActivity, trackSessionActivity, watchActivityRoster } from '../sessionActivity'
import { resolvedPatch, syncPendingForSession, watchPending } from '../pending'
import { dropsForeignEvent } from '../events/attribution'
import { notifSessionId, type WireEvent } from '../events/wire'
import { validIdentity } from '../../../api/interaction'

/**
 * 聚焦时补拉 git 分支和原生会话，以覆盖在外部终端产生的变化。
 * 仅前台设备续订 Host 的两分钟目录观察窗口，分支变化仍由 git_head_changed 推送。
 */
function watchForeground(get: () => ChatState): () => void {
  let lastCatalogPull = 0
  const pullCatalog = () => {
    if (document.visibilityState === 'hidden') return
    const state = get()
    if (state.conn !== 'ready' && state.conn !== 'busy') return
    if (!state.runtimes?.some(runtime => runtime.available && runtime.capabilities.sessionArchive)) return
    if (Date.now() - lastCatalogPull < 1000) return
    lastCatalogPull = Date.now()
    void state.refreshSessionLists(0)
  }
  const onForeground = () => {
    if (document.visibilityState === 'hidden') return
    void get().refreshGitInfo?.()
    pullCatalog()
  }
  const timer = window.setInterval(pullCatalog, 90_000)
  window.addEventListener('focus', onForeground)
  document.addEventListener('visibilitychange', onForeground)
  return () => {
    window.clearInterval(timer)
    window.removeEventListener('focus', onForeground)
    document.removeEventListener('visibilitychange', onForeground)
  }
}

export function initChat(
  set: SetState,
  get: () => ChatState,
  api: StoreApi<ChatState>,
): () => void {
    const { bufferHistoryWindowEvent, clearContinueSessionTimer, clearPeerSessionLoad, runtime } = globalsFor(get)
    const { armSubagentTurnSettleFallback, clearSubagentSettleTimer, clearTurnBlipTimer } = turnTimersFor(get)
    const { applyQueueChanged } = queueFor(get)
    const { loadGlobalModeFlags, loadPlanModes, modeStorageKey, saveModeFlags, savePlanMode } = modesFor(get)
    const { target, transport } = paneOf(get)
    const recovery = watchRecovery(get, set, api)
    const stopActivity = watchActivityRoster(api)
    const unsub = transport.onEvent((ev) => {
      // 会话列表也展示未选中会话的阶段。这里只看直播，历史回放不会经过这里。
      trackSessionActivity(get(), set, ev)
      const s = get()
      if (ev.type === 'local_sse_disconnected' && s.mode === 'local') {
        s.stopTopTaskPolling()
        set({ runtimeHost: undefined, workspaceEpoch: (s.workspaceEpoch ?? 0) + 1 })
        return
      }
      if (ev.type === 'client_request_resolved' && validIdentity(ev) && !s.guestIdentity && ev.msgSeq == null &&
          ev.sessionId && ev.sessionId !== s.sessionId && (!ev.hostId || ev.hostId === s.hostId)) {
        set(resolvedPatch(s, ev))
        return
      }
      // hub 慢消费者 resync：必须在下方 historyLoading 窗口过滤之前
      // 拦截——落进窗口缓冲的话，重放阶段（historyLoading 已落回
      // false）会再次触发重建，形成重建循环。防抖（重建进行中忽略
      // 新 resync）在 handleResyncRebuild 内。
      if ((ev.type === 'resync' || ev.type === 'live_gap') && s.sessionId && !s.guestIdentity) {
        if (s.entries?.length && s.cwd) {
          recovery.request()
          return
        }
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
      if (ev.type === 'hello' && ev.service !== 'hub') seedSessionActivity(get(), set, ev)
    })
    // Persist mode flags. Permission mode (ask/auto/always-approve) is
    // process-global on the agent side (client-scoped yolo_mode_changed
    // broadcast), so its copy is ONE global record shared by every
    // session — a hint for maybeReseed, not the live badge source.
    // Plan mode is per-session. Skipped while history is (re)building
    // so a mid-replay persist cannot clobber live-known flags.
    const unsubMode = api.subscribe((s, prev) => {
      if (s.historyLoading || s.historyLoadingMore) return
      if (s.permissionMode !== prev.permissionMode && currentRuntime(s)?.capabilities.processSharedMode) {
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
        ...(target && initialPaneView(target, transport.getLocalHostId() ?? undefined)),
      })
    }
    const stopNativePreferences = watchNativePreferences(api)
    const unsubDensity = usePins.subscribe((next, prev) => {
      const before = densityForRank(prev.fePrefs.toolDensityRank)
      const after = densityForRank(next.fePrefs.toolDensityRank)
      if (before !== after) applyDensityDefaults(set, before, after)
    })
    // 置顶/待办偏好从 hub 拉取并合并（localStorage 是离线缓存；host
    // 报过的 HUB_URL 是持久层，见 historyPins.ts）。无 hub 地址时跳过。
    // 延迟到宏任务：StrictMode 的 effect 双调用（setup → cleanup →
    // setup）会在同步阶段立刻 disconnect 一次，直接调用会被它 abort
    // （"[pins] hub 同步失败 AbortError"），延迟后只有最终的连接在飞。
    // id 必须留着在 cleanup 里清：否则首次挂载的定时器在 cleanup 之后
    // 照样触发（多同步一次），卸载场景更是在 transport.disconnect()
    // 之后触发，必然被 abort 并打一行控制台错误。
    const pinsSyncTimer = setTimeout(() => {
      if (!target) void usePins.getState().syncPrefsFromHub()
    }, 0)
    // 多 Tab 同步：监听 storage 事件，当另一标签页（同源）切换了全局权限模式
    // （ask / auto / always-approve）或当前会话的 planMode 时，本标签页立即同步。
    const onStorage = (e: StorageEvent) => {
      if (e.key === modeStorageKey(MODE_FLAGS_KEY)) {
        const runtimeInfo = currentRuntime(get())
        if (runtimeInfo && !runtimeInfo.capabilities.processSharedMode) return
        const flags = loadGlobalModeFlags()
        if (flags.permissionMode !== undefined) {
          applyModeFlags(set, { permissionMode: flags.permissionMode })
        } else {
          set({ permissionMode: undefined })
        }
      } else if (e.key === modeStorageKey(PLAN_FLAGS_KEY)) {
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
    const unsubForeground = watchForeground(get)
    const unsubscribePending = watchPending(get, set, api.subscribe)
    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('storage', onStorage)
      }
      unsubscribePending()
      stopActivity()
      recovery.stop()
      unsubForeground()
      clearTimeout(pinsSyncTimer)
      unsub()
      unsubMode()
      unsubDensity()
      stopNativePreferences()
      clearContinueSessionTimer()
      clearPeerSessionLoad()
      clearSubagentSettleTimer()
      clearTurnBlipTimer()
      streamFor(get).clearStreamBuf()
      elicitationFor(get).clearUrlWait()
      runtime.sessionSwitchGen++
      get().stopTopTaskPolling()
      set({ runtimeHost: undefined, sessionActivity: undefined, workspaceEpoch: (get().workspaceEpoch ?? 0) + 1 })
      transport.disconnect()
    }
  }
