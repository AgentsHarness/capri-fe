import type { PaneOwner } from '../paneScope'
import { paneService } from '../paneScope'
import type { ContentBlock, ScrollEntry } from '../../api/types'
import type { ChatState, SetState } from './types'
import { nid } from './ids'
import { toolVerb } from './format'
import {
  streamFor,
  finishThought,
  flushLiveStream,
  isEmptyAssistant,
  sealAssistantStream,
  sealThought,
} from './stream'
import { isTurnEndLine, tailHasRetryBanner, turnIsLive, turnMarker } from './turnStatus'
import { isBashBlocks, promptAttachments, userRowText } from '../promptQueue'
import { globalsFor } from './globals'
import type { StreamBufKind } from './stream'

export type { StreamBufKind }

/**
 * 回合终态戳记（幂等盖章）。done / prompt_complete / turn_completed /
 * cancelled 多载体都会收口同一回合，后到者不得抹掉先到者盖下的回合/流
 * 身份——`rejectClosedTurnAgentOutput` 靠它放行下一个自动唤醒轮（kill
 * 通知、子代理完成注入；触发提示是隐藏 system-reminder，不清这道守卫）。
 * 没有新身份可用时保留旧值，最后写入的 endMs 只是时间参考。
 */
export function completedTurnStamp(
  prev: ChatState['lastCompletedTurn'],
  turnStartMs: number | undefined,
  streamStartMs: number | undefined,
  endMs: number | undefined,
): ChatState['lastCompletedTurn'] {
  return {
    ...(prev?.turnStartMs != null ? { turnStartMs: prev.turnStartMs } : {}),
    ...(prev?.streamStartMs != null ? { streamStartMs: prev.streamStartMs } : {}),
    ...(turnStartMs != null ? { turnStartMs } : {}),
    ...(streamStartMs != null ? { streamStartMs } : {}),
    ...(endMs != null ? { endMs } : {}),
  }
}

/** 回合收口时同步把当前会话名册行状态切回 idle，避免标题栏短暂残留 [1 思考中]。 */
export function settleSessionRowStatus(
  sessions: ChatState['sessions'],
  sessionId: string | undefined,
): ChatState['sessions'] {
  if (!sessionId || !Array.isArray(sessions)) return sessions
  let changed = false
  const next = sessions.map((row) => {
    if (row.sessionId !== sessionId || !row.status) return row
    if (!row.status.busy && row.status.state !== 'active' && !row.status.awaitingInput) return row
    changed = true
    return { ...row, status: { ...row.status, busy: false, awaitingInput: false, state: 'idle' as const } }
  })
  return changed ? next : sessions
}

export function finalizeTurn(
  set: SetState,
  get: () => ChatState,
  stopReason: string | undefined,
  wireElapsedMs?: number,
  predictionTurnId?: string,
): void {
  const { flushStreamBuf } = streamFor(get)
  // 流式缓冲先落库：收口前的最后一段思考文本不能丢（兜底定时器路径
  // 不经 handleEvent，这里统一保证）。
  flushStreamBuf(set, get)
  const wasLive = turnIsLive(get())
  const turnStart = get().turnStartedAt
  const failedTurn =
    stopReason === 'error' ||
    stopReason === 'rate_limit' ||
    stopReason === 'cancelled'
  // TUI prompt_origin.rs: no-output turns suppress the marker (had_output
  // → None); bash turns (the `!` shell-mode prompt) suppress it too.
  //
  // 从末尾扫到**本回合的 user 行**为止：只有走到 user 行才知道这回合是不是
  // shell 回合。此前的写法在遇到第一条 assistant/thought/tool 就 break，
  // 于是 bashTurn 只可能在 hasOutput 为 false 时为真（那种情况本来就不出
  // 标记）——等于 shell 回合的抑制从未生效，`!cmd` 跑完照样多一行
  // "Worked for 0.2s"。
  let bashTurn = false
  let hasOutput = false
  const scan = get().entries
  for (let i = scan.length - 1; i >= 0; i--) {
    const e = scan[i]
    if (e.kind === 'user') {
      bashTurn = e.isShell === true
      break
    }
    if (e.kind === 'assistant' || e.kind === 'thought' || e.kind === 'tool') {
      hasOutput = true
    }
  }
  const marker =
    turnIsLive(get()) && !failedTurn && !bashTurn && hasOutput
      ? turnMarker(
          // Wire elapsed (turn_completed 的 elapsed_ms) 优先：agent 墙钟
          // 权威值，免疫本端时钟偏差 / 收口延迟；旧 agent 缺省走本地推导。
          wireElapsedMs ?? (turnStart != null ? Date.now() - turnStart : undefined),
        )
      : null
  set((s) => {
    // 收口前把 liveStream 文本并入对应条目（流式期间文本在 liveStream，
    // 回合终态必须落回 entry.text；flushLiveStream 同时清空 liveStream）。
    const flushed = flushLiveStream(s)
    return {
      conn: 'ready',
      sessions: settleSessionRowStatus(s.sessions, s.sessionId),
      // Blue "待处理" until the next user message.
      phaseText: '待处理',
      awaitingNext: true,
      openAssistantId: undefined,
      openThoughtId: undefined,
      runningHook: null,
      currentStreamStartMs: undefined,
      // 幂等收尾：三个终态载体都会收口同一回合，第二次进来时锚点
      // （turnStartedAt / currentStreamStartMs）已被第一次清空——照常
      // 重写会抹掉已盖的 turnStartMs/streamStartMs，随后
      // rejectClosedTurnAgentOutput 会把下一个自动唤醒轮的 thought/正文
      // 当成"上一回合的迟到输出"整轮丢掉（只剩工具行和标记）。
      lastCompletedTurn: {
        ...completedTurnStamp(s.lastCompletedTurn, turnStart, s.currentStreamStartMs, Date.now()),
        // The trailing done event closes the same turn a second time.
        prediction: !wasLive ? s.lastCompletedTurn?.prediction
          : predictionTurnId && !bashTurn && hasOutput ? { sourceTurnId: predictionTurnId } : undefined,
      },
      turnStartedAt: undefined,
      currentPromptId: undefined,
      promptAcceptedAt: undefined,
      // Turn end: the host resolved every outstanding permission request
      // (approval timeout / completion), so a non-empty pending queue
      // here is stale — drop it (TUI drain_permission_queue).
      pending: [],
      xaiRequests: [],
      liveStream: null,
      entries: [
        ...settleTurnEntries(flushed.entries, {}, get),
        ...(marker ? [marker] : []),
      ],
    }
  })
  // 回合终态：刷新 composer 状态条的会话统计（host 侧已把本回合的
  // usage / 耗时落盘，/api/session-stats 重新扫描即可拿到最新值）。
  if (wasLive) void get().refreshSessionStats('correct')
}

// ── 收养回合开始（server-authoritative drain）───────────────────────
// agent 在回合结束时自动 pop 队首并开下一回合，广播 queue_changed 带
// running_prompt_id；applyQueueChanged 命中本地镜像行后，这里渲染该
// prompt 的用户行（与 send() 的用户行渲染同款：seal 旧流、append user
// entry、conn busy、pendingOptimisticUserId 供 user_chunk echo 吸收）。
// 绝不调 transport.prompt —— 回合已经在 agent 侧运行，本端只收养显示。
// turnIsLive 守卫：上一回合仍在本端 live 时返回 false（由调用方暂存，
// 等收口后再收养），避免截断在飞回合 / 双锚定 / 用户行顺序错乱。
export function adoptTurn(
  set: SetState,
  get: () => ChatState,
  adopted: { id: string; text: string; blocks?: ContentBlock[] },
): boolean {
  const { flushStreamBuf } = streamFor(get)
  if (turnIsLive(get())) return false
  flushStreamBuf(set, get)
  // Seal any leftover thought from prior turn, then append the user row.
  const sealedAsst = sealAssistantStream(get())
  const sealed = sealThought(sealedAsst)
  const userId = nid()
  const userEntry = {
    id: userId,
    kind: 'user' as const,
    promptId: adopted.id,
    delivery: 'running' as const,
    // 纯图片行的权威正文是空的（agent 的 queue text 只拼 text blocks）——
    // 用每张图的标记兜底，收养出来的用户行才不是一条空白。
    text: userRowText(adopted.text, adopted.blocks),
    ...promptAttachments(adopted.text, adopted.blocks),
    // 排队的 direct-bash 命令出队开跑：$ 前缀只能从本地那份 blocks 认
    // （广播正文不带块 `_meta`）。
    ...(isBashBlocks(adopted.blocks) ? { isShell: true } : {}),
    ts: Date.now(),
  }
  set({
    ...sealed,
    entries: [...sealed.entries, userEntry],
    openAssistantId: undefined,
    openThoughtId: undefined,
    currentStreamStartMs: undefined,
    lastCompletedTurn: undefined,
    pendingOptimisticUserId: userId,
    // 队列出队开跑 = TUI queue drain 的 follow_new_turn(Some(prompt), flip)：
    // 队首消息开始新回合时也应用通用设置里的「发送后翻页」。
    lastSentPromptId: userId,
    conn: 'busy',
    phaseText: 'Waiting for response…',
    awaitingNext: false,
    turnStartedAt: Date.now(),
    // 收养回合的身份 = 权威队列广播的 running_prompt_id（agent 侧
    // queue_meta 同 id）——终端事件按它 exact-pid 匹配。
    currentPromptId: adopted.id,
    // 新回合开始：上一回合的 suggestion chips 退役（与 send 同款）。
    followUps: undefined,
    followUpsResponseId: undefined,
    genRate: undefined,
  })
  return true
}

/**
 * 消费 FIFO 交接的暂存收养：上一回合已收口（turnIsLive 为 false）时
 * 立即按收养渲染新回合。没有暂存或旧回合仍 live 时无事发生。
 */
export function flushPendingRunningAdoption(
  set: SetState,
  get: () => ChatState,
): boolean {
  const pending = get().pendingRunningAdoption
  if (!pending || turnIsLive(get())) return false
  set({ pendingRunningAdoption: undefined })
  adoptTurn(set, get, pending)
  return true
}

// ── 子代理回合收口兜底（任务 2）────────────────────────────────────
// 主回合的终态事件（done/turn_completed/cancelled/prompt_complete）理论
// 上恒带父会话 sid；但若 agent/宿主把父回合终态归属到子代理会话（已知
// child sid），init 守卫会把它路由进子代理迷你 scrollback，主回合永远
// 等不到自己的 done —— 卡在 "Responding…"。这里在已知子代理 sid 的
// 终态事件到达且父回合仍 live、无未决父活动时，武装一个延迟收口：15 秒
// 内父会话有任何推进事件（chunk/thought/tool/…）即取消（正常流程中父
// 会在子代理结束后继续输出，或自己的终态先到），只有父回合确实被遗留
// 时才触发收口。

export const SUBAGENT_SETTLE_GRACE_MS = 15_000

/** 只有回合自身的终态才触发收口，工具和后台活动的结束由各自的处理器消费。 */
export { TURN_TERMINAL_TYPES } from '../../api/types/events.generated'

/**
 * 父会话自身推进事件：任一到达即视为父回合仍在活动（子代理收口兜底
 * 据此取消）。子代理自身的通知（subagent_spawned/progress/finished）与
 * 连接层事件（hello/ready/status/…）不在此列。
 */
export const PARENT_TURN_ACTIVITY_TYPES = new Set([
  'chunk',
  'thought',
  'tool_call',
  'tool_call_update',
  'image',
  'plan',
  'usage',
  'response_started',
  'reasoning_completed',
  'user_message',
  'user_chunk',
  'done',
  'turn_completed',
  'cancelled',
  'client_request',
  'client_request_resolved',
  'busy',
  'error',
])

/**
 * 子代理会话自身的推进事件：任一到达即视为该子代理仍在活动（多回合
 * 子代理的下一回合）——撤消上一终态武装的兜底。usage/status 等旁路事件
 * 不算（回合终态后紧跟的 usage 提取不能取消刚武装的兜底）。
 */
export const SUBAGENT_VIEW_ACTIVITY_TYPES = new Set([
  'chunk',
  'thought',
  'tool_call',
  'tool_call_update',
  'user_message',
  'user_chunk',
  'plan',
  'image',
  'response_started',
  'reasoning_completed',
])

/** 父回合是否有未决活动（open 流式条目 / 运行中工具）。 */
export function parentTurnHasOpenActivity(s: ChatState): boolean {
  if (s.openAssistantId != null || s.openThoughtId != null) return true
  return s.entries.some(
    (e) =>
      (e.kind === 'tool' && (e.status === 'pending' || e.status === 'in_progress')) ||
      (e.kind === 'thought' && e.streaming),
  )
}

/**
 * HTTP 通道瞬断看门狗（回合级，对应 sendPrompt catch 的路径 2）：POST
 * /api/prompt 的 fetch 在回合中途被网络层拒绝（"Failed to fetch" / 代理
 * reset），但 live 通道（SSE/WS）仍在为同一回合输送事件——错误行是假
 * 警报，回合实际会正常收口，故武装一个兜底：若宽限期内同一回合仍
 * live 且 live 通道已断开（host 真不可达、回合卡死），才补上原错误态
 * （error 行 + conn:'error'）；回合已收口 / 会话已切换 / 新回合已开始 /
 * 通道仍开 → no-op（瞬断自愈或结果已由 live 通道渲染）。
 */
export const TURN_BLIP_GRACE_MS = 10_000

/**
 * Whether the scrollback tail already ends with a turn-end marker/cue and
 * no content after it. Stored history may carry BOTH response_completed
 * and turn_completed for one turn (hook/recap notifications can sit
 * between them) — the duplicate must not append a second marker/cue.
 * Non-content chrome (status/error lines) is walked past; the first
 * content entry (user/thought/assistant/tool/task/…) ends the scan.
 */
export function tailAlreadyTurnEnded(entries: ScrollEntry[]): boolean {
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i]
    if (e.kind === 'status' || e.kind === 'error') continue
    if (e.kind === 'session_event') {
      if (isTurnEndLine(e)) return true
      continue
    }
    return false
  }
  return false
}

/**
 * TurnFailed 标记是否该跳过（TUI turn_completion.rs::terminal_marker 的两个
 * 抑制臂）：
 *
 *  - 尾部已有收口标记 → 是（多载体收口同一回合，标记只能有一行）；
 *  - error / rate_limit：尾部已有本回合的 retry 横幅（推理失败 / 重试已耗尽）
 *    → 是。TUI 里 `TurnStopReason::RateLimit => None`，`Error` 且
 *    `error_banner_present` → `None`（banner 已把 reason 报给用户，再画一行
 *    "Turn failed: <同一个原因>" 只是重复）。
 *
 * cancelled 不受横幅影响：TUI 的 TurnCancelled 同样不被错误横幅抑制。
 */
export function turnFailureMarkerSuppressed(
  entries: ScrollEntry[],
  stopReason: string | undefined,
): boolean {
  if (tailAlreadyTurnEnded(entries)) return true
  if (stopReason !== 'error' && stopReason !== 'rate_limit') return false
  return tailHasRetryBanner(entries)
}

/**
 * TUI idle watcher cue (turn_status.rs format_still_running): counts-first,
 * "·"-joined, pluralized kinds, " still running" suffix — e.g.
 * `"2 commands · 1 monitor still running"`. Live rows (running) and
 * top-strip tasks (topTasks — the agent's own registry) count, so every
 * task behind this cue is one this session can actually kill.
 *
 * A replayed 'started' row WITHOUT its completion is deliberately NOT
 * counted: history replay renders task_backgrounded as a display-only row
 * (running: false on purpose, so the ⠋N chip / running bar never count
 * settled history), and the session file can simply end with that event —
 * the task died with its owner and no task_completed was ever written.
 * The transcript can never settle such a row, so "no completion row" is
 * NOT liveness evidence; the host probe (topTasks) is the only authority
 * for restored tasks. Live rows always pair 'started' with running: true,
 * so counting `running` alone covers the live path.
 */
/**
 * Settle streaming/running entries at turn end (assistant/thought/tool).
 *
 * `replay` marks historical content settled outside `replayUpdates`
 * (snapshot rebuild / paging): its tools stay without `finishedAt`, so the
 * new-block preview never plays on replayed rows.
 */
export function settleTurnEntries(
  entries: ScrollEntry[],
  opts: { replay?: boolean } = {},
  owner?: PaneOwner,
): ScrollEntry[] {
  const { historyReplayActive } = globalsFor(owner)
  const replay = opts.replay === true || historyReplayActive()
  const kept: ScrollEntry[] = []
  for (const e of entries) {
    if (e.kind === 'assistant') {
      if (isEmptyAssistant(e)) continue
      kept.push(e.streaming ? { ...e, streaming: false } : e)
      continue
    }
    if (e.kind === 'thought' && e.streaming) {
      kept.push(finishThought(e))
      continue
    }
    if (e.kind === 'tool' && (e.status === 'pending' || e.status === 'in_progress')) {
      kept.push({
        ...e,
        status: 'completed',
        verb: toolVerb(e.kindName, false),
        ...(replay ? {} : { finishedAt: Date.now() }),
      })
      continue
    }
    if (!replay && e.kind === 'bg_task' && e.running && e.toolCallId && !e.crossedTurn) {
      kept.push({ ...e, crossedTurn: true })
      continue
    }
    // Subagents are deliberately NOT settled here, same as bg_task: a
    // subagent without a `subagent_finished` in the loaded history was
    // still running when the snapshot was taken (or its finish is parked
    // in pendingSubagentFinishes until the spawn page replays) — only the
    // finish event ends it. Sealing at turn end would rewrite a genuinely
    // in-flight subagent into a green "Agent done" and drop it from the
    // top running-chip / tasks bar, exactly what the TUI avoids by
    // tracking subagent_sessions independently of the parent turn.
    kept.push(e)
  }
  return kept
}

export const turnTimersFor = paneService((pane) => {
  const { transport } = pane
  const { clearStreamBuf } = streamFor(pane)

  let subagentSettleTimer: number | null = null

  function clearSubagentSettleTimer(): void {
    if (subagentSettleTimer != null) {
      window.clearTimeout(subagentSettleTimer)
      subagentSettleTimer = null
    }
  }

  /**
   * 武装兜底：已知子代理会话的收口事件到达且父回合 live、无未决父活动时，
   * 延迟收口父回合（触发时再复核一次同样的条件）。同一等待窗口内重复的
   * 终态事件不重复武装。
   */
  function armSubagentTurnSettleFallback(
    set: SetState,
    get: () => ChatState,
  ): void {
    const s = get()
    if (!turnIsLive(s) || parentTurnHasOpenActivity(s)) return
    if (subagentSettleTimer != null) return
    // 武装时捕获兜底所属的父会话：定时器可能在会话切换之后才触发，而
    // finalizeTurn 作用于当前会话的 conn/entries/streamBuf——跨会话触发
    // 会把刚切换的新会话的活跃回合错误收口。
    const armedSessionId = s.sessionId
    subagentSettleTimer = window.setTimeout(() => {
      subagentSettleTimer = null
      const cur = get()
      // 会话已切换：兜底属于离开的会话，绝不为当前会话收口。
      if (cur.sessionId !== armedSessionId) return
      if (!turnIsLive(cur) || parentTurnHasOpenActivity(cur)) return
      finalizeTurn(set, get, undefined)
    }, SUBAGENT_SETTLE_GRACE_MS)
  }

  let turnBlipTimer: number | null = null

  function clearTurnBlipTimer(): void {
    if (turnBlipTimer != null) {
      window.clearTimeout(turnBlipTimer)
      turnBlipTimer = null
    }
  }

  /**
   * 武装瞬断看门狗。捕获武装时的回合身份（会话 + turnStartedAt）：触发
   * 时同一回合仍 live 才动作——回合已收口 / 新回合已开始 / 会话已切换
   * 都不该补错误态（那会污染已成功收口的视图）。
   */
  function armTurnBlipWatchdog(
    set: SetState,
    get: () => ChatState,
    msg: string,
  ): void {
    if (turnBlipTimer != null) return
    const armedSessionId = get().sessionId
    const armedTurnStart = get().turnStartedAt
    turnBlipTimer = window.setTimeout(() => {
      turnBlipTimer = null
      const cur = get()
      if (cur.sessionId !== armedSessionId || cur.turnStartedAt !== armedTurnStart) {
        return
      }
      if (!turnIsLive(cur)) return
      // 通道仍开：回合还在正常推进（长工具调用、静默期都可能）——不动。
      if (transport.isLiveOpen()) return
      clearStreamBuf()
      // 看门狗触发时 live 通道已断——live error 事件不会再来，顶栏提示必须
      // 就地设置（host 级失败，会话无关，不进时间线、不写 statusText）。
      get().setLayerError('host', {
        level: 'error',
        message: msg,
        at: Date.now(),
      })
      set({
        ...sealThought(cur),
        pendingOptimisticUserId: undefined,
        conn: 'error',
        statusText: '',
        awaitingNext: false,
        turnStartedAt: undefined,
        currentPromptId: undefined,
        promptAcceptedAt: undefined,
      })
    }, TURN_BLIP_GRACE_MS)
  }

  return { clearSubagentSettleTimer, armSubagentTurnSettleFallback, clearTurnBlipTimer, armTurnBlipWatchdog }
})

export const { clearSubagentSettleTimer, armSubagentTurnSettleFallback, clearTurnBlipTimer, armTurnBlipWatchdog } = turnTimersFor()
