import type { AcpEvent } from '../../api/types'
import { hostEventTrait } from '../../api/types/events.generated'
import type { ChatState, SetState } from './types'
import {
  globalsFor,
  LIVE_STREAM_HISTORY_GAP_TOAST,
  LIVE_STREAM_HISTORY_GAP_TOAST_ID,
  LIVE_STREAM_HISTORY_GAP_TOAST_MS,
} from './globals'
import { flushPendingRunningAdoption, TURN_TERMINAL_TYPES } from './turnLifecycle'
import { toastFor } from '../toast'
import { streamFor } from './stream'
import { viewRuntime } from './runtimes'
import { handleConnEvent } from './events/conn'
import { handleUserStreamEvent } from './events/userStream'
import { handleToolEvent } from './events/tools'
import { handleTurnEndEvent } from './events/turnEnd'
import { handleSessionCtrlEvent } from './events/sessionCtrl'
import { handleSessionNotification } from './events/sessionNotif'
import { handleExtEvent } from './events/ext'
import { normalizeSessionEvent } from './events/normalize'
import { deliveryEntries, promptTarget, updateDelivery } from './localPrompts'
import { eventPromptId } from './turnStatus'

/**
 * 切进进行中的会话后，第一条 live 正文决定快照是否缺了它的前半段。
 *
 * 只有 assistant 正文值得提示：思考块缺开头不改变用户读到的回答，而推理
 * 模型大半时间都在思考，按思考流判定等于每次切会话都弹一次。同一路流在
 * 接入后先看到过思考段时，正文段是接入之后才开始的，前半段并不缺。
 * 回合终态撤掉一次性检测：此后可能还有 gap-pull 回放的旧 chunk，不能
 * 拿它误报（也可能根本不会再有正文）。
 */
function maybeToastLiveStreamHistoryGap(
  get: () => ChatState,
  ev: AcpEvent,
): void {
  const { claimLiveGapToast, liveStreamPrefixMissingFromHistory, noteLiveStreamSeen, runtime } = globalsFor(get)
  const { pushToast } = toastFor(get)
  if (!runtime.historyLiveJoinCheck) return
  if (TURN_TERMINAL_TYPES.has(ev.type)) {
    runtime.historyLiveJoinCheck = false
    runtime.historyLiveStreamSeen.clear()
    runtime.historySnapStreamKeys.clear()
    return
  }
  if (ev.type !== 'chunk' && ev.type !== 'thought') return
  const sid = (ev as { sessionId?: string }).sessionId
  if (sid == null || sid !== get().sessionId) return
  if (ev.type === 'thought') {
    noteLiveStreamSeen(ev)
    return
  }
  runtime.historyLiveJoinCheck = false
  const missing = liveStreamPrefixMissingFromHistory(ev)
  runtime.historyLiveStreamSeen.clear()
  runtime.historySnapStreamKeys.clear()
  if (!missing) return
  if (!claimLiveGapToast(sid, ev)) return
  pushToast(LIVE_STREAM_HISTORY_GAP_TOAST, {
    id: LIVE_STREAM_HISTORY_GAP_TOAST_ID,
    type: 'warning',
    durationMs: LIVE_STREAM_HISTORY_GAP_TOAST_MS,
  })
}

export function handleChatEvent(
  set: SetState,
  get: () => ChatState,
  ev: AcpEvent,
  draftToolIndex?: ChatState['toolIndex'],
): void {
  const { dropLiveCoveredBySnapshot } = globalsFor(get)
  const { flushStreamBufBeforeEvent } = streamFor(get)
  // resync 由 transport/init 层处理（全量重建，见 store/chat/resync.ts），
  // 不是聊天事件；任何其他路径漏到这里都直接忽略，绝不参与流缓冲/分发。
  if (ev.type === 'resync') return
  // 上行裁剪占位（宿主 trimUnwatched）：正文被宿主省掉了，只剩 seq 保序。
  // 必须在 flushStreamBufBeforeEvent 之前返回——否则它会误当成一次流边界
  // 把正在流式的文本切段。目标会话的正文由 loadHistory 从宿主历史重建。
  if (ev.type === 'trimmed') return
  if (get().hostUpgradeRequired && ev.type !== 'hello' && ev.type !== 'hosts_changed' && ev.type !== 'hub_conn') return
  // Buffered events can outlive the transport's host selection.
  const source = (ev as { hostId?: string }).hostId
  const selected = get().selectedHostId
  if (source && selected && source !== selected) return
  // Process events arrive without session IDs. Filter before normalization,
  // which converts provider notifications into shared session updates.
  if (ev.type !== 'hello' && ev.type !== 'sessions_changed' &&
      'runtimeId' in ev && ev.runtimeId && !('sessionId' in ev && ev.sessionId) &&
      ev.runtimeId !== viewRuntime(get())) return
  // Page refresh of a completed turn: hello → loadHistory paints the
  // snapshot, then hub gap-pull replays the same last-turn live events
  // after historyLoading drops. Those frames carry sessionId + the
  // original agentTimestampMs ≤ snapTail — drop them so the last
  // message is not appended a second time. Snapshot replay has no
  // sessionId and is unaffected.
  if (dropLiveCoveredBySnapshot(ev)) return
  ev = normalizeSessionEvent(ev)
  if (TURN_TERMINAL_TYPES.has(ev.type) || ev.type === 'user_chunk' ||
      (ev.type === 'error' && ev.sessionId && ev.source !== 'transport' && ev.code !== 'session_in_use')) {
    const state = get()
    const promptId = eventPromptId(ev)
    if (promptId && (!('sessionId' in ev) || !ev.sessionId || ev.sessionId === state.sessionId)) {
      const delivery = ev.type === 'user_chunk' ? 'running' : 'finished'
      const entries = deliveryEntries(state.entries, promptId, delivery)
      updateDelivery(promptTarget(state), promptId, delivery)
      if (entries !== state.entries) {
        const source = entries.find(row => row.kind === 'user' && row.promptId === promptId)
        set({ entries: source ? entries.filter(row => row.kind !== 'error' || row.retryUserId !== source.id) : entries })
      }
    }
    // Credit the original send, without flushing the next turn's live stream.
    if ('sessionId' in ev && ev.sessionId && ev.sessionId === state.sessionId && state.currentPromptId &&
        (TURN_TERMINAL_TYPES.has(ev.type) || (ev.type === 'error' && promptId)) && promptId !== state.currentPromptId) return
  }
  maybeToastLiveStreamHistoryGap(get, ev)
  // 归一化之后再判：流式缓冲的「同类不 flush」必须按**真正会被派发的**
  // 事件形状决定。若在改写之前判，一个 type:'chunk' 但带 envelope
  // update 的事件会被当成同类流跳过 flush，随后却走 session_notification
  // 分支落一行非流式内容——缓冲文本的顺序就错到它后面去了。
  flushStreamBufBeforeEvent(set, get, ev)
  try {
    // 静默事件也要保持流缓冲和队列的时序。只有 trimmed 在归一前直接跳过。
    if (hostEventTrait(ev.type).render === 'ignored') return
    if (handleConnEvent(set, get, ev)) return
    if (handleUserStreamEvent(set, get, ev)) return
    if (handleToolEvent(set, get, ev, draftToolIndex)) return
    if (handleTurnEndEvent(set, get, ev)) return
    if (handleSessionCtrlEvent(set, get, ev)) return
    if (ev.type === 'session_notification') {
      handleSessionNotification(set, get, ev)
      return
    }
    if (handleExtEvent(set, get, ev)) return
    maybeWarnUnhandledTyped(String(ev.type))
  } finally {
    // 任一终态 rail（done / turn_completed / cancelled / prompt_complete）
    // 处理完都可能已收口旧回合：接上 FIFO 交接暂存的新回合。queue_changed
    // 自身处理时旧回合仍 live，这里天然是 no-op。
    flushPendingRunningAdoption(set, get)
  }
}

/** 已知静默事件由共享契约标注。未识别的新增事件在开发模式下按类型提示一次。 */
const warnedTyped = new Set<string>()
function maybeWarnUnhandledTyped(type: string): void {
  if (!import.meta.env.DEV || warnedTyped.has(type)) return
  warnedTyped.add(type)
  // eslint-disable-next-line no-console
  console.warn(
    `[chatEvent] 未处理的 typed 事件: ${type} —— 若为宿主新增的转发，` +
      '请在 store/chat/events/ 补消费点，或在 wire/events 标注为 ignored',
  )
}

/** 测试用：重置告警去重集合。 */
export function resetUnhandledTypedWarningsForTest(): void {
  warnedTyped.clear()
}
