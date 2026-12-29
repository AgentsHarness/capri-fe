import { paneOf } from '../paneScope'
import { extension } from './extensions'
import type { AcpEvent, ScrollEntry, ToolCall } from '../../api/types'
import { queueFor } from '../promptQueue'
import { uiFor } from '../ui'
import type { ChatState, SetState } from './types'
import { nid } from './ids'
import { globalsFor, captureAsyncScope, isAsyncScopeCurrent } from './globals'
import { pendingSnapshot } from './pending'
import { modesFor } from './modePersist'
import { workspaceScope } from './workspace'
import { formatTurnDuration } from './format'
import { toolCallIdOf, toolsFor } from './tools'
import { streamFor, flushLiveStream, sealThought, sealThoughtVisual } from './stream'
import { settleTurnEntries } from './turnLifecycle'
import { hasLiveRunningWork } from './topTasks'
import { topTaskFrom } from './tasks'
import type { ActivitySubagent } from '../../api/types/session.payloads.generated'
import { spliceBtwEntries } from './btwReplay'
import {
  INITIAL_TURN_LIMIT,
  INITIAL_TURNS,
  applyThoughtHoist,
  findMsgSeqGap,
  foldTaskRows,
  historyHasMorePage,
  sortEntriesByMsgSeq,
} from './historyPage'
import { applyEntryLiteStats, applyEntryMsgSeq, type ReplayPage } from './envelopeReplay'
import {
  historyDetailParam,
  resetToolFillCache,
} from './historyFill'
import { clearSubagentTurnAnchors } from './subagentView'
import { entryTimestamp } from './entries'
import {
  envelopeAgentTimestampMs,
  envelopeReplayStreamKey,
  envelopeTimestamp,
  eventAgentTimestampMs,
  replayEnvelopeKeys,
  replayEventKeys,
  type RawEnvelope,
} from './envelopeParse'

/**
 * 等任务探活的上限（见 loadHistory 的 awaitBeforeReplay）。
 *
 * 探活本机直连约 50ms，走 hub 中继实测 1.0–1.5s，而首屏快照通常更晚落地，
 * 所以正常情形下这道门不等任何东西。上限只为探活卡在飞（中继抖动时同一次
 * status 实测能从 0.6ms 跳到 6.6s）兜底：宁可退化成「画了一行悬空 started」，
 * 也不值得让首帧空等下去。
 */
const TASK_PROBE_AWAIT_MS = 800

// 工具正文可占快照的数十 MB。先按调用分桶，仅在加载窗口收到同一调用的
// live 事件时生成完整语义键。桶随本次加载（含切会话的 500ms 窗口）释放。
export type SnapshotTools = Map<string, RawEnvelope[] | Map<string, number>>

function updateToolId(update?: ToolCall) {
  if (update?.sessionUpdate === 'tool_call' || update?.sessionUpdate === 'tool_call_update') {
    return toolCallIdOf(update)
  }
}

function bufferedToolId(ev: AcpEvent) {
  if (ev.type === 'tool_call') return toolCallIdOf(ev.toolCall)
  if (ev.type === 'tool_call_update') return toolCallIdOf(ev.toolCallUpdate)
  if (ev.type === 'session_notification') {
    return updateToolId(ev.params?.update as ToolCall | undefined)
  }
}

function indexEnvelope(counts: Map<string, number>, envelope: RawEnvelope) {
  for (const key of replayEnvelopeKeys(envelope)) {
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }
}

function consumeSnapshotEvent(ev: AcpEvent, tools: SnapshotTools, other: Map<string, number>) {
  const id = bufferedToolId(ev)
  let counts = other
  if (id) {
    const bucket = tools.get(id)
    if (!bucket) return false
    if (Array.isArray(bucket)) {
      counts = new Map()
      for (const envelope of bucket) indexEnvelope(counts, envelope)
      tools.set(id, counts)
    } else {
      counts = bucket
    }
  }
  for (const key of replayEventKeys(ev)) {
    const count = counts.get(key) ?? 0
    if (count > 0) {
      if (count === 1) counts.delete(key)
      else counts.set(key, count - 1)
      return true
    }
  }
  return false
}

const LIVE_DEDUP_KEY_PREFIXES = ['chunk:', 'thought:', 'user:', 'image:']

/** 移除窗口回放结束后 dropLiveCoveredBySnapshot 永不查询的临时去重键。 */
export function pruneSnapshotWindowKeys(keys: Map<string, number>): void {
  for (const key of keys.keys()) {
    if (!LIVE_DEDUP_KEY_PREFIXES.some((p) => key.startsWith(p))) keys.delete(key)
  }
}

/**
 * Replay events received while rebuilding a history snapshot. Timestamp is
 * only a fast path: stored timestamps are normalized to epoch ms, and keys
 * cover tools, plans, images, and other non-text updates without timestamps.
 */
export function replayHistoryWindowBuffer(get: () => ChatState, tools: SnapshotTools): void {
  const { runtime } = globalsFor(get)
  const buffered = runtime.historyWindowBuffer
  runtime.historyWindowBuffer = []
  if (buffered.length === 0) return
  const snapTail = runtime.historySnapTail
  for (const ev of buffered) {
    if (consumeSnapshotEvent(ev, tools, runtime.historySnapEventKeys)) continue
    const ts = eventAgentTimestampMs(ev)
    if (snapTail != null && ts != null && ts <= snapTail) continue
    // With no comparable timestamp or key, retaining the event is safer than
    // silently losing a tool/plan/image update during the load window.
    get().handleEvent(ev)
  }
}

export type HistoryLoadOptions = {
  snapshotTools?: SnapshotTools
  recoverFrom?: number
  resume?: Promise<unknown>
  awaitBeforeReplay?: Promise<unknown>
  page?: import('../../api/types/history').SessionHistoryPage
}

export async function loadHistory(
  set: SetState,
  get: () => ChatState,
  replayPage: ReplayPage,
  sessionId: string,
  cwd: string,
  opts: HistoryLoadOptions = {},
): Promise<void> {
  const { clearHistoryWindowBuffer, runtime } = globalsFor(get)
  const { clearSuppressedTools } = toolsFor(get)
  const { clearStreamBuf } = streamFor(get)
  const { useUiStore } = uiFor(get)
  const { transport } = paneOf(get)
  const { restorePlanMode } = modesFor(get)
  function restoredPlan() {
    const state = get()
    const snapshot = state.runtimeModeSnapshot
    if (snapshot?.scope === workspaceScope(state) && snapshot.plan !== undefined) return { planMode: snapshot.plan }
    return restorePlanMode(sessionId)
  }
  const { reconcileQueue } = queueFor(get)
    const loadSid = sessionId
    const preservePosition = opts.recoverFrom != null && get().entries.length > 0
    const previousLoad = get().historyLoadedAt
    const scope = captureAsyncScope(get, sessionId, cwd)
    const epoch = get().workspaceEpoch
    const staleLoad = () =>
      !isAsyncScopeCurrent(get, scope) ||
      epoch !== get().workspaceEpoch ||
      get().sessionId !== loadSid ||
      get().cwd !== cwd
    // 本次加载的序号。stale 早退必须归还自己设上的 historyLoading——早退
    // 分支后面没有任何收口点，留在 true 上就是一个永不结束的「加载会话…」
    // （访客首屏实测：hub hello 回填 host 锚点 → scope 判失效 → 永久转圈）。
    // 序号比对保证不会误清新一次加载的加载位。
    const token = ++runtime.loadToken
    const abandon = (): void => {
      if (token !== runtime.loadToken) return
      if (get().historyLoading) set({ historyLoading: false })
    }
    if (staleLoad()) {
      opts.snapshotTools?.clear()
      return
    }
    // Reset the scrollback; load only the newest turn (turnIndex: 1).
    // Older turns load on scroll-up via loadMoreHistory — one turn per
    // gesture. Sticky pins the user prompt when it scrolls away; after
    // a prepend it pins the newly loaded turn's user (no pre-fetch of
    // the previous turn for sticky).
    clearSuppressedTools()
    // lite 补全的区间去重集合按「这一批条目」为作用域：重建快照即全部作废
    // （切会话 / rewind 重载 / 刷新都走这里），在途的后台补全一并取消。
    resetToolFillCache(get)
    clearSubagentTurnAnchors(get)
    // 流式缓冲丢弃：换会话后旧流的文本绝不能落进新 scrollback。
    clearStreamBuf()
    // 调用前锚定了 sessionId，这里不匹配说明调用后、执行前会话已被切走
    // （newSession / resetToEmpty / switchHost）——连 entries 清空都不该
    // 发生，直接收口标志返回。
    if (staleLoad()) {
      opts.snapshotTools?.clear()
      abandon()
      return
    }
    // A same-session gap rebuild can replace a page that contained the only
    // live evidence of a task. Preserve its ID until a positive terminal.
    const knownTasks = [...get().topTasks]
    const knownAgents: ActivitySubagent[] = []
    if (opts.awaitBeforeReplay && get().historySessionId === sessionId && get().historyCwd === cwd) {
      for (const entry of get().entries) {
        if (entry.kind === 'bg_task' && entry.running && entry.taskId && !get().activityFinished?.has(entry.taskId)) {
          const row = topTaskFrom(entry)
          if (row && !knownTasks.some(item => item.taskId === row.taskId)) knownTasks.push(row)
        } else if (entry.kind === 'subagent' && entry.running && entry.subagentId) {
          knownAgents.push({ ...entry, subagentId: entry.subagentId, parentSessionId: sessionId,
            description: entry.title, startedAtEpochMs: entry.startedAt, turnCount: entry.turns, toolCallCount: entry.toolCalls })
        }
      }
    }
    // Join-gap detection is per load: disarm until this snapshot's
    // turnOpen is known. Load start is the subscribe wall clock for
    // streamStartMs (agent epoch ms) comparisons.
    runtime.historyLiveJoinCheck = false
    runtime.historyLoadStartedAt = Date.now()
    runtime.historySnapStreamKeys.clear()
    runtime.historyLiveStreamSeen.clear()
    useUiStore.getState().closeOverlay('diff-review')
    useUiStore.getState().closeOverlay('memory')
    set({
      historyOpen: false,
      historyLoading: true,
      historyLoadedAt: undefined,
      historySessionId: sessionId,
      historyCwd: cwd,
      historyTotalCount: undefined,
      historyLoadedCount: 0,
      historyLoadedStart: undefined,
      historyHasMore: false,
      historyLoadingMore: false,
      historyPromptStarts: undefined,
      historyPromptPreviews: undefined,
      historyTurnIdx: 0,
      historyLoadError: undefined,
      historyPrependedAt: undefined,
      historyAnchorId: undefined,
      liteFillBusy: 0,
      entries: [],
      liveStream: null,
      currentStreamStartMs: undefined,
      lastCompletedTurn: undefined,
      openAssistantId: undefined,
      openThoughtId: undefined,
      pendingOptimisticUserId: undefined,
      toolIndex: {},
      // Live approvals come from hello/status, not replayed history.
      ...pendingSnapshot(get(), [...get().pending, ...get().xaiRequests], sessionId),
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
      topTasks: knownTasks,
      // NOTE: topTasks is NOT reset here — continueSession pulls the still
      // running set from the agent's registry BEFORE loadHistory, and
      // replayUpdates needs it populated to skip "Task started" rows of
      // running tasks (those live in the top strip only). The registry is
      // the strip's only source, so a task from another grok process never
      // lands here; it shows up as the detached hint instead
      // (applyDetachedProbe).
      // NOTE: gitInfo is NOT reset here. continueSession (and the hello
      // handler) fires refreshGitInfo in parallel with this load, so the
      // branch usually arrives BEFORE this reset runs — wiping it here
      // lost the branch with nothing left to restore it, since a resumed
      // idle session never emits git_head_changed (only a real HEAD change
      // does). Switches blank it up front instead: continueSession's entry
      // set and the hello re-anchor.
      // Permission mode is process-global (follows the agent) — do NOT
      // reset it when swapping sessions. loadHistory used to blank the
      // composer badge for the duration of replay, then only restore
      // localStorage (empty after an agent-restart clear, so a config
      // default of always-approve never came back).
      planMode: false,
      mcpServers: [],
      mcpInit: undefined,
      selectedId: null,
      focusMode: 'prompt',
      expandedGroups: new Set(),
      viewerEntryId: null,
      viewerTask: undefined,
      followUps: undefined,
      followUpsResponseId: undefined,
      // 新会话上下文：清空分层错误栈。
      layerErrors: {},
      // 同会话恢复时，Codex 历史只有调用消耗。保留窗口读数，等回放或统计校正。
      usage: opts.recoverFrom != null ? get().usage : undefined,
      statsScopeKey: undefined, statsFreshAt: undefined, statsReadAt: undefined,
      sessionStatus: undefined,
      runningHook: null,
      todoCounts: undefined,
      todos: undefined,
      turnStartedAt: undefined,
      currentPromptId: undefined,
      genRate: undefined,
      // 换会话复位：旧会话的「待处理」标记绝不能在新会话触发 Composer
      // 自动发送；标题/目标/工作流同理是会话级状态，须一并清空。
      awaitingNext: false,
      sessionTitle: undefined,
      goalState: undefined,
      goalReceivedAt: undefined,
      workflowRuns: {},
      sessionInbox: [],
      scheduledTasks: [],
    })
    // goalSnapAt 是快照的保守时间锚：加载窗口里到达的 live goal_updated
    // 若晚于它，就不能被这份更旧的快照覆盖。
    const goalSnapAt = Date.now()
    try {
      // 首页始终只拉最后 1 轮（turnIndex: INITIAL_TURNS），渲染这一轮。
      // 上一条由用户上滑 loadMoreHistory 按需加载——不再为 sticky 预取
      // 多轮。宿主不返回 promptStarts 时 hasMore 走按条数 offset 兜底。
      let promptStarts: number[] | undefined
      let turnIdx = 0
      // Turn metadata of the newest replayed page (real start time + open
      // flag), used below to restore the in-flight turn timer.
      let replayMeta: {
        turnStartedAt?: number
        turnOpen: boolean
        entryMsgSeq?: Map<string, number>
        entryMsgSeqEnd?: Map<string, number>
        entryLiteOmitted?: Map<string, number>
      } = {
        turnOpen: false,
      }
      // 加载期间会话被切走：放弃本次加载（先把加载位还回去），绝不把
      // 旧会话的页灌进新视图。
      if (staleLoad()) {
        opts.snapshotTools?.clear()
        abandon()
        return
      }
      // turnIndex only — no limit. Capping at INITIAL_TURN_LIMIT used to
      // cut the END of long last turns (agent returns [start, start+limit)),
      // so assistant text / turn_completed after the cap never appeared
      // between that user message and the next. Older turns still page via
      // loadMoreHistory (previousTurnWindow / offset fallback).
      const detail = opts.page ? undefined : historyDetailParam()
      const r = opts.page ?? await transport.loadSessionHistory(sessionId, cwd, {
        turnIndex: INITIAL_TURNS,
        ...(detail ? { detail } : {}),
      })
      if (staleLoad()) {
        opts.snapshotTools?.clear()
        abandon()
        return
      }
      // 并行切会话（continueSession）：快照 fetch 与任务探活同时发出，
      // 但回放应用必须等探活结果（replayUpdates 跳过仍在跑任务的
      // started 行）。探活失败已被调用方内部消化，await 不会抛；等待上限
      // 见 TASK_PROBE_AWAIT_MS。
      if (opts.awaitBeforeReplay) {
        let waiter: ReturnType<typeof setTimeout> | undefined
        try {
          await Promise.race([
            opts.awaitBeforeReplay,
            new Promise<void>((r) => {
              waiter = setTimeout(r, TASK_PROBE_AWAIT_MS)
            }),
          ])
        } finally {
          if (waiter !== undefined) clearTimeout(waiter)
        }
        if (staleLoad()) {
          opts.snapshotTools?.clear()
          abandon()
          return
        }
      }
      promptStarts = r.promptStarts
      const recoverFrom = opts.recoverFrom
      if (promptStarts?.length) {
        turnIdx = recoverFrom == null ? Math.max(0, promptStarts.length - INITIAL_TURNS)
          : Math.max(0, promptStarts.findLastIndex(start => start <= recoverFrom))
      }
      const updates = r.updates ?? []
      // 页内 msgSeq 连续性自检：页来自 turnIndex 切片，host 归一化序号
      // 会话内密集，正常必须连续（断裂说明 host 归一化/切片异常）。
      if (import.meta.env.DEV && r.projected !== 'lite') {
        const gap = findMsgSeqGap(updates)
        if (gap) console.warn(`[acp history] 页内 msgSeq 不连续：${gap}`)
      }
      const fetched = updates.length
      const total = r.totalCount ?? 0
      // Normalize every stored timestamp to epoch milliseconds before comparing
      // it with live agentTimestampMs. Build semantic keys as the fallback for
      // events whose payload has no comparable timestamp.
      // 边界必须取 envelope 自己的 _meta.agentTimestampMs（毫秒级）：shell
      // 写盘的粗粒度 timestamp 是秒级取整，最新 envelope 内 chunk 的毫秒
      // 时间戳可能晚于该取整点——刷新时 hub 缓冲回放的细粒度 chunk（与
      // 快照聚合 envelope 关于同一内容）语义键永远不相等，若兜底边界仍用
      // 秒级戳，最新 envelope 覆盖的最后 ~1 秒内容会漏过去重被再次回放，
      // 表现为最后一条 assistant 文本重复。_meta.agentTimestampMs 是该
      // envelope 批内最新 chunk 的时间，批内所有细粒度 chunk 均 <= 它，
      // 边界因此覆盖整个快照；无 _meta 的旧日志回退粗粒度写盘戳。
      let snapTail: number | undefined
      const snapshotTools: SnapshotTools = opts.snapshotTools ?? new Map()
      snapshotTools.clear()
      runtime.historySnapEventKeys.clear()
      runtime.historySnapStreamKeys.clear()
      for (const update of updates) {
        const keyTime =
          envelopeAgentTimestampMs(update) ??
          envelopeTimestamp(update as Parameters<typeof envelopeTimestamp>[0])
        if (keyTime != null && (snapTail == null || keyTime > snapTail)) {
          snapTail = keyTime
        }
        const envelope = update as RawEnvelope
        const id = updateToolId(envelope.params?.update)
        if (id) {
          const bucket = snapshotTools.get(id)
          if (Array.isArray(bucket)) bucket.push(envelope)
          else snapshotTools.set(id, [envelope])
        } else {
          indexEnvelope(runtime.historySnapEventKeys, envelope)
        }
        const streamKey = envelopeReplayStreamKey(update)
        if (streamKey) runtime.historySnapStreamKeys.add(streamKey)
      }
      // Newest page: rebuild from scratch. This page carries the
      // session's FINAL context usage (newest envelope) — the only
      // page allowed to update the context chip.
      replayMeta = replayPage(updates)
      // 绝对游标：按轮次时最老已加载行 = promptStarts[turnIdx]；
      // 否则视作从尾部加载了 fetched 条 → start = total - fetched。
      // 后续 loadMore 一律用绝对 offset，live 追加抬高 total 也不会重叠。
      const turnBased =
        promptStarts != null && promptStarts.length > 0 && total > 0
      const loadedStart = turnBased
        ? promptStarts![turnIdx]!
        : fetched === 0
          ? total || 0
          : Math.max(0, (total || fetched) - fetched)
      const loaded =
        total > 0 ? Math.max(0, total - loadedStart) : fetched
      // 先把 liveStream 文本并入条目，再按是否仍 open 收口。
      // 切勿在未 flush 时 liveStream:null——thought/assistant 流式期间
      // 正文只在 liveStream，直接清空会留下 text:'' 的空壳；随后
      // loadMore 的首条 user 触发 sealThought 会删掉空壳，length 收缩，
      // 新 user 落入「已加载区」被 merge 甩到时间线末尾。
      const flushed = flushLiveStream(get())
      const openThought =
        flushed.openThoughtId != null
          ? flushed.entries.findLast(
              (e): e is Extract<ScrollEntry, { kind: 'thought' }> =>
                e.id === flushed.openThoughtId && e.kind === 'thought',
            )
          : undefined
      const keepOpenThought =
        replayMeta.turnOpen && openThought != null && !openThought.liteOmitted
      // 进行中回合的非精简思考保留 openThoughtId（仅视觉收口），重连后
      // 同 thoughtId 的后续分片才能续写同一块并收到完整耗时；已结束回合
      // 或精简占位行（正文为 '…'）仍照常彻底封口。
      const sealed = keepOpenThought ? sealThoughtVisual(flushed) : sealThought(flushed)
      // 回放条目补盖信封 msgSeq；全部带 msgSeq 时按其稳定排序（契约：
      // 任一条目缺失则完全保持现有行为，不排序）。lite 投影过的工具行再补
      // 盖 msgSeqEnd / liteOmitted（展开时按区间回拉全量正文的坐标）。
      const stampedEntries = applyEntryLiteStats(
        applyEntryMsgSeq(sealed.entries, replayMeta.entryMsgSeq, r.updates),
        replayMeta.entryMsgSeqEnd,
        replayMeta.entryLiteOmitted,
      )
      const sortedEntries = foldTaskRows(sortEntriesByMsgSeq(stampedEntries), get().bgTaskIndex)
      // 已结束的回合：settle + 清流式指针。仍 open（真·进行中）时保留
      // open*，但 liveStream 已 flush，文本不会丢。
      // /btw 回放记录：host 初始页按窗口附带（btw_history.jsonl），按锚点
      // 缝进时间线；本页窗口之外的锚点随更早页加载（loadMoreHistory）。
      const entries = spliceBtwEntries(
        applyThoughtHoist(
          replayMeta.turnOpen
            ? sortedEntries
            : settleTurnEntries(sortedEntries, { replay: true }),
        ),
        r.btw ?? [],
      )
      // 按轮次模式：还有更早轮次 ⟺ 游标 > 0；按条数兜底：loadedStart > 0。
      const hasMore = turnBased
        ? turnIdx > 0
        : loadedStart > 0 && historyHasMorePage(total || undefined, loaded, fetched, INITIAL_TURN_LIMIT)
      if (staleLoad()) {
        snapshotTools.clear()
        abandon()
        return
      }
      // snapTail 必须在 historyLoading 落回 false 之前生效：刷新走
      // hello → loadHistory，门控一落，hub gap-pull 的上一轮 live
      // 事件会当新事件进 handleEvent；水位晚于门控的话最后一条会再
      // 画一遍（user_chunk 还会清掉 lastCompletedTurn，整轮复读）。
      runtime.historySnapTail = snapTail
      set({
        historyTotalCount: total || undefined,
        historyLoadedCount: loaded,
        historyLoadedStart: total > 0 || fetched > 0 ? loadedStart : undefined,
        historyHasMore: hasMore,
        historyPromptStarts: promptStarts,
        historyPromptPreviews: r.promptPreviews,
        historyTurnIdx: turnIdx,
        conn: 'ready',
        entries,
        liveStream: null,
        currentStreamStartMs: replayMeta.turnOpen
          ? get().currentStreamStartMs
          : undefined,
        openAssistantId: replayMeta.turnOpen ? sealed.openAssistantId : undefined,
        openThoughtId: replayMeta.turnOpen ? sealed.openThoughtId : undefined,
      })
      // A local snapshot can beat a cold session/resume. Show the history
      // immediately, but keep live controls and queue reads gated until the
      // Host has attached the session, even after the task probe times out.
      if (opts.resume) {
        await opts.resume
        if (token !== runtime.loadToken || staleLoad()) {
          snapshotTools.clear()
          abandon()
          return
        }
      }
      set({
        historyLoading: false,
        // Replay of stored thought chunks drives conn to 'busy'; history is
        // not a live turn — the user must be able to type right away.
        conn: 'ready',
        // In-flight session (replayed tail has no turn_completed): restore
        // the REAL turn start from the envelope timestamps so the timer
        // reads "已进行 Xs" instead of anchoring at replay time. Live
        // events arriving after the replay keep this start (busy keeps
        // turnStartedAt via ??). Closed turns clear it.
        // 恢复回合的 pid 无法从回放推导：置空走 legacy 匹配——残留的
        // 旧 pid 会把该回合自己的 live 终端事件误判成迟到事件（pid
        // 不符被忽略 → 回合卡死）。
        ...(replayMeta.turnOpen
          ? {
              turnStartedAt: replayMeta.turnStartedAt,
              currentPromptId: undefined,
              phaseText: replayMeta.turnStartedAt
                ? `回合进行中（已进行 ${formatTurnDuration(
                    Date.now() - replayMeta.turnStartedAt,
                  )}）`
                : '回合进行中',
            }
          : {
              turnStartedAt: undefined,
              currentPromptId: undefined,
              phaseText: `历史已加载 (共 ${get().historyTotalCount ?? '?'} 条更新)`,
            }),
        historyLoadedAt: preservePosition ? previousLoad : Date.now(),
        // 权限徽标是进程级、只信 agent 回声，历史回放不覆盖。
        // plan 是会话态，从 per-session 副本补充。
        ...restoredPlan(),
      })
      const applyGoalSnapshot = (goal: unknown) => {
        if (staleLoad()) return
        if (!goal || typeof goal !== 'object') return
        const g = goal as Record<string, unknown>
        // cleared 目标等同于没有目标：GoalChip 不渲染，但残留的
        // total/completed_deliverables 会让 TodoChip 回退显示旧进度。
        if (g.status === 'cleared') return
        // 加载窗口里已经到达的 live goal_updated 比这份快照新：
        // 不能用快照把它覆盖回去。
        const liveAt = get().goalReceivedAt
        if (liveAt != null && liveAt >= goalSnapAt) return
        set({ goalState: g, goalReceivedAt: Date.now() })
      }
      if ((get().guestIdentity || extension(get(), 'host.goal')) && 'goal' in r) {
        applyGoalSnapshot(r.goal)
      }
      // 方案 A：快照重建完成，回放窗口期（historyLoading 期间）缓冲的
      // live 内容事件——busy 会话切换时快照拉取间隙产生的 chunk/
      // thought 不丢。会话已切走时丢弃残留（回放会污染新会话视图）。
      if (staleLoad()) {
        snapshotTools.clear()
        clearHistoryWindowBuffer()
        abandon()
        return
      }
      // In-flight tail: agent may still be aggregating the current
      // complete block in memory (not yet on disk). Arm a one-shot so
      // the first live chunk/thought can toast if that prefix is missing.
      runtime.historyLiveJoinCheck = replayMeta.turnOpen
      replayHistoryWindowBuffer(get, snapshotTools)
      if (!opts.snapshotTools) {
        snapshotTools.clear()
        pruneSnapshotWindowKeys(runtime.historySnapEventKeys)
      }
      if (knownAgents.length) get().applyRunningSubagents(knownAgents.filter(row => !get().subagentIndex[row.subagentId]))
      // 会话级 recap 缓存回填：该会话最近一次摘要（display-only、不
      // 持久化）在跨会话期间到达时只进了 cache——这里在历史重建后
      // 按生成时间就近插回对应对话位置（会话中间生成的 recap 显示在
      // 中间，而不是贴在最末尾）。滚动区已含同文本 recap（live 事件
      // 刚 append 过）则跳过，避免同一视图内重复；entries 重建后
      // 每次都会重新回填，重复加载始终可见。
      const cachedRecap = get().recapCache[loadSid]
      if (
        cachedRecap &&
        !staleLoad() &&
        !get().entries.some(
          (e) =>
            e.kind === 'session_event' && e.recap === true && e.text === cachedRecap.text,
        )
      ) {
        const recapEntry: ScrollEntry = {
          id: nid(),
          kind: 'session_event',
          text: cachedRecap.text,
          recap: true,
          open: true,
        }
        // 定位插入点：最后一条时间戳 <= 生成时刻的条目之后（条目
        // 时间取 ts / startedAt；无时间戳的条目跳过，天然落到邻近
        // 有时间的条目之间）。找不到则插到开头；等于末尾则贴末尾。
        const at = cachedRecap.at
        let insertIdx = -1
        const entries = get().entries
        for (let i = 0; i < entries.length; i++) {
          const t = entryTimestamp(entries[i])
          if (t != null && t <= at) insertIdx = i
        }
        set({
          entries: [
            ...entries.slice(0, insertIdx + 1),
            recapEntry,
            ...entries.slice(insertIdx + 1),
          ],
        })
      }
      // History already rendered the running turn. Only reconcile the mirror.
      void reconcileQueue(true)
    } catch (e) {
      opts.snapshotTools?.clear()
      const msg = e instanceof Error ? e.message : String(e)
      if (staleLoad()) {
        clearHistoryWindowBuffer()
        abandon()
        return
      }
      if (knownAgents.length) get().applyRunningSubagents(knownAgents)
      // 快照失败：无回放基准（continueSession 的 grace timer 会再触发
      // 一次回放，缓冲必须为空才不会误渲染）。重试由调用方重新缓冲。
      clearHistoryWindowBuffer()
      set({
        historyLoading: false,
        conn: 'ready',
        phaseText: '历史加载失败',
        historyLoadError: msg,
        ...restoredPlan(),
        // 已加载出内容时保留内容 + 内联错误行（就地重试语义）；完全没
        // 加载出来时保持空列表，由 scrollback 中央"加载失败"覆盖层显示。
        entries:
          get().entries.length > 0
            ? [...get().entries, { id: nid(), kind: 'error', text: msg }]
            : [],
      })
    }
  }

/**
 * 快照重建 + 任务探活一起发（同 continueSession 的形状）：探活与快照的
 * 网络往返重叠，只有「回放落地」这一步严格等探活结果——replayUpdates 需要
 * 已知的在跑任务集合才能跳过那行 `Task started`（见 envelopeReplay），否则
 * 时间线里会出现一行永远等不到完成行的假进行中。
 *
 * 用于不经过 continueSession 的全量重建入口（hello 首屏回锚、hub resync
 * 重建、多 tab peer 重建、rewind 对齐后重载）：这些路径以前完全不刷新运行中
 * 任务，顶部任务条因此是空的、也没有轮询去收口。轮询只在确实有东西要盯时
 * 才开——本会话在跑的任务（topTasks）、游离进程提示（detachedTasks）或
 * 回放/注册表补出来的在跑子代理（entries 里的 running subagent）：空闲
 * 会话挂一个 10s 定时器，一页开着就是每小时 360 次没用的请求。
 *
 * 返回快照重建的 promise（调用方要接后续动作，如 peer 重建后补拉 pending）。
 */
export function loadHistoryWithTaskProbe(
  get: () => ChatState,
  sessionId: string,
  cwd: string,
): Promise<void> {
  const scope = captureAsyncScope(get, sessionId, cwd)
  const epoch = get().workspaceEpoch
  const tasksP = get().prefetchRunningTasks(sessionId, cwd)
  const historyP = get().loadHistory(sessionId, cwd, { awaitBeforeReplay: tasksP })
  // Preserve the existing first-paint timeout. A late response still repairs
  // the strip and folds child rows only after history has replaced entries.
  function apply(value: Awaited<typeof tasksP>) {
    const s = get()
    if (!isAsyncScopeCurrent(get, scope) || epoch !== s.workspaceEpoch) return
    if (value?.length) s.applyRunningSubagents(value)
    if (hasLiveRunningWork(get())) s.startTopTaskPolling(sessionId, cwd)
  }
  return Promise.resolve(historyP).then(() => { void tasksP.then(apply) })
}
