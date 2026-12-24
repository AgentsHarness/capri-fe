import type { AcpEvent, ScrollEntry } from '../../../api/types'
import type { ChatState, SetState } from '../types'
import { nid } from '../ids'
import { imageSrc } from '../format'
import {
  streamFor,
  assertStreamInvariants,
  completeThought,
  flushLiveStream,
  sealAssistantStream,
  sealThought,
  sealThoughtVisual,
  thoughtElapsedMs,
  thoughtStartedAt,
} from '../stream'
import { adoptLiveTurnStart, eventPromptId } from '../turnStatus'
import {
  classifyUserPrompt,
  findOptimisticUserAbsorbIndex,
  userPromptTextsMatch,
} from '../envelopeParse'

function finiteStreamStart(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/**
 * Keep the TUI stream boundary rule: assistant and thought chunks with the
 * same streamStartMs share one assistant stream; a changed value closes both
 * open streaming entries before the new event is handled.
 */
function rejectClosedTurnAgentOutput(
  set: SetState,
  get: () => ChatState,
  ev: Extract<AcpEvent, { type: 'chunk' | 'thought' }>,
): boolean {
  const completed = get().lastCompletedTurn
  if (!completed) return false
  const incoming = finiteStreamStart(ev.streamStartMs)
  // A different stamped stream can only be a new server-side turn. Let it
  // through and retire the old guard; an unmarked event is ambiguous and is
  // dropped until the next user event explicitly opens a turn.
  if (incoming != null && completed.streamStartMs != null) {
    if (incoming !== completed.streamStartMs) {
      set({ lastCompletedTurn: undefined })
      return false
    }
    return true
  }
  // 流身份不完整（旧快照被重复收尾抹平过 / 上一个回合没有流式正文，
  // 如纯工具轮）：退到回合身份比对。turnStartMs 不同 = 新回合——自动唤醒
  // 轮（kill 通知、子代理完成注入）正是这种情况，不能整轮丢掉。
  const incomingTurn = finiteStreamStart(ev.turnStartMs)
  if (incomingTurn != null && completed.turnStartMs != null) {
    if (incomingTurn !== completed.turnStartMs) {
      set({ lastCompletedTurn: undefined })
      return false
    }
    return true
  }
  // A terminal event leaves the view idle until the next user prompt. Agent
  // chunks that arrive in that gap are late delivery from the closed turn;
  // accepting one would recreate a streaming row and flip the composer back
  // to Thinking…/Responding….
  return true
}

/**
 * Keep the TUI stream boundary rule: assistant and thought chunks with the
 * same streamStartMs share one assistant stream; a changed value closes both
 * open streaming entries before the new event is handled.
 */
function prepareAgentStream(
  set: SetState,
  get: () => ChatState,
  streamStartMs: unknown,
): void {
  const { flushStreamBuf } = streamFor(get)
  const incoming = finiteStreamStart(streamStartMs)
  if (incoming == null) return
  const current = get().currentStreamStartMs
  if (current == null) {
    set({ currentStreamStartMs: incoming })
    return
  }
  if (current === incoming) return

  // A same-kind rAF buffer is not flushed by handleChatEvent's type switch;
  // commit it before closing the previous stream.
  flushStreamBuf(set, get)
  const before = get()
  const withThoughtSealed = sealThought(flushLiveStream(before))
  const sealed = sealAssistantStream({ ...before, ...withThoughtSealed })
  set({ ...sealed, currentStreamStartMs: incoming })
}
/**
 * TUI `HookRunStarted` 的释放腿：shell 侧承诺「匹配的 HookExecution 或
 * 后续回合输出」结束等待态（extensions/notification.rs）。空批次 /
 * all-skipped 批次可能没有 hook_execution，首个 agent 输出就是兜底释放点。
 */
function releaseRunningHook(
  set: SetState,
  get: () => ChatState,
  ev: AcpEvent,
): void {
  const hook = get().runningHook
  if (!hook) return
  // 多会话广播：别的会话的输出不能解除本会话的等待态。
  const sid = (ev as { sessionId?: string }).sessionId
  if (sid && sid !== get().sessionId) return
  // 批次开闸那一刻就已经排在 shell 缓冲里的正文（时间戳不晚于批次开始，
  // TUI `chunk_predates_hook_batch`）不是「回合继续」的证据：它先于闸门
  // 产生，放行会把闸门状态在真正结束前抹掉。两边都带 agent 时间戳时
  // 才可判定；缺一侧（旧 shell / 旧 host）退回原先的立即释放。
  const stamped = (ev as { agentTimestampMs?: unknown }).agentTimestampMs
  if (
    hook.startedAtMs != null &&
    typeof stamped === 'number' &&
    Number.isFinite(stamped) &&
    stamped <= hook.startedAtMs
  ) {
    return
  }
  set({ runningHook: null })
}

export function handleUserStreamEvent(
  set: SetState,
  get: () => ChatState,
  ev: AcpEvent,
): boolean {
  const { appendStreamBuf, flushStreamBuf } = streamFor(get)
  // 首个输出（思考 / 正文 / 图片）到达即解除 hook 等待态（见上）。
  if (ev.type === 'chunk' || ev.type === 'thought' || ev.type === 'image') {
    releaseRunningHook(set, get, ev)
  }
  switch (ev.type) {
      case 'user_message':
      case 'user_chunk': {
        // 多会话广播（host withSid 约定）：非当前会话的回合流事件忽略
        // （后台回合的 echo 不能进当前 transcript；replay 无 sessionId，
        // 照常通过）。
        if (ev.sessionId && ev.sessionId !== get().sessionId) break
        // A user event opens the next turn, including a hidden injected
        // prompt. Clear the closed-turn guard before classification so the
        // following agent chunk is not mistaken for late output — except a
        // recap echo of the last prompt after a closed snapshot load
        // (page-refresh gap-pull): that must NOT open a new turn, or the
        // last assistant is painted twice.
        const closedTurn = get().lastCompletedTurn
        const pendingUserId = get().pendingOptimisticUserId
        if (get().awaitingNext || closedTurn) {
          if (
            !(
              ev.type === 'user_chunk' &&
              closedTurn &&
              !pendingUserId && !eventPromptId(ev)
            )
          ) {
            set({ awaitingNext: false, lastCompletedTurn: undefined })
          }
        }
        // 权威回合开始修正（队列收养回合的本地锚定误差，见
        // adoptLiveTurnStart）。
        adoptLiveTurnStart(set, get, ev)
        // Live echo (user_chunk) or history replay (user_message). Classify
        // like TUI handle_user_message: cron → UserPromptBlock::cron, other
        // system-reminder / auto-wake echoes → hidden, else normal prompt.
        const raw = ev.text || ''
        if (!raw) break
        // The host forwards chunk/content-block meta on live user_chunk
        // events (same shape the replay path reads): hideFromScrollback
        // drops the row, displayText overrides the raw text, displayAsCron
        // marks cron framing. Without this, live and replay classified the
        // same system-injected prompt differently.
        if (ev.type === 'user_chunk') {
          if (ev.hideFromScrollback === true) break
        }
        const metaText =
          ev.type === 'user_chunk' && typeof ev.displayText === 'string'
            ? ev.displayText
            : undefined
        const metaCron = ev.type === 'user_chunk' && ev.displayAsCron === true
        const classified = classifyUserPrompt(
          metaText ?? raw,
          ev.type === 'user_message' ? ev.isCron : metaCron,
        )
        if (!classified) break
        // Close the assistant stream: merge liveStream text into the
        // entry BEFORE the streaming:false seal, then seal any thought.
        const flushed = flushLiveStream(get())
        const sealed = sealThought(flushed)
        const entries = sealed.entries.map((e) =>
          e.id === sealed.openAssistantId && e.kind === 'assistant'
            ? { ...e, streaming: false }
            : e,
        )
        const ts = ev.type === 'user_message' ? (ev.ts ?? Date.now()) : Date.now()
        const promptId = eventPromptId(ev)

        // send() already appended a UserPromptBlock for interactive prompts;
        // the agent then echoes the same turn as user_message_chunk →
        // user_chunk. Absorb the echo into that row so scrollback does not
        // show two identical user messages. Cron/inject paths never set
        // pendingOptimisticUserId and still create a fresh row.
        if (ev.type === 'user_chunk') {
          const absorbIdx = promptId
            ? entries.findIndex(entry => entry.kind === 'user' && entry.promptId === promptId)
            : findOptimisticUserAbsorbIndex(entries, pendingUserId, classified.text)
          if (absorbIdx >= 0) {
            const match = entries[absorbIdx]
            if (match.kind === 'user' && match.delivery === 'finished') break
            // agent 盖章的发送时刻（params._meta.agentTimestampMs，host
            // 透传）：收养场景用户行 ts 是本地收养时刻（可能晚几分钟），
            // 修正为真实发送时刻，与回放路径的 envelope 时间戳对齐。
            const anyEv = ev as { agentTimestampMs?: unknown }
            const agentTs =
              typeof anyEv.agentTimestampMs === 'number' &&
              Number.isFinite(anyEv.agentTimestampMs) &&
              anyEv.agentTimestampMs > 0
                ? anyEv.agentTimestampMs
                : undefined
            set({
              ...sealed,
              openAssistantId: undefined,
              currentStreamStartMs: undefined,
              pendingOptimisticUserId: pendingUserId === match.id ? undefined : pendingUserId,
              entries: entries.map((e, i) =>
                i === absorbIdx && e.kind === 'user'
                  ? {
                      ...e,
                      ...(promptId ? { delivery: 'running' as const } : {}),
                      // Prefer classified body (wrappers / cron framing stripped).
                      text: classified.text,
                      isCron: classified.isCron || e.isCron || undefined,
                      expanded: false,
                      ...(agentTs != null ? { ts: agentTs } : {}),
                    }
                  : e,
              ),
            })
            break
          }
          // Closed-turn recap (no pending optimistic row): the echo matches
          // the last user prompt sitting above the "Worked for" marker.
          // Ignore it so gap-pull after refresh does not append a second
          // copy of the last turn. A genuinely new prompt has different
          // text (or pendingOptimisticUserId from send()).
          if (closedTurn && !pendingUserId && !promptId) {
            let lastUserText: string | undefined
            for (let i = entries.length - 1; i >= 0; i--) {
              const e = entries[i]
              if (e.kind === 'user') {
                lastUserText = e.text
                break
              }
            }
            if (
              lastUserText != null &&
              userPromptTextsMatch(lastUserText, classified.text)
            ) {
              break
            }
            // Different text → real next prompt; drop the closed-turn guard
            // that was kept above so later agent chunks are accepted.
            set({ awaitingNext: false, lastCompletedTurn: undefined })
          }
        }

        set({
          ...sealed,
          openAssistantId: undefined,
          currentStreamStartMs: undefined,
          pendingOptimisticUserId: undefined,
          entries: [
            ...entries,
            {
              id: nid(),
              kind: 'user',
              text: classified.text,
              ...(promptId ? { promptId, ...(ev.type === 'user_chunk' ? { delivery: 'running' as const } : {}) } : {}),
              isCron: classified.isCron || undefined,
              isInterjection:
                (ev.type === 'user_message' ? ev.isInterjection : classified.isInterjection) ||
                undefined,
              // TUI `!` 直连 shell 回放行：host 带块 `_meta.bash_command`
              // （live 侧的乐观行由 send(fromShell) 打标），渲染成 `$ cmd`。
              isShell: ev.isShell || undefined,
              ts,
              expanded: false,
              // 回放聚合用户行携带首条 chunk 的 msgSeq（live 事件无）。
              ...(ev.msgSeq != null ? { msgSeq: ev.msgSeq } : {}),
            },
          ],
        })
        break
      }
      case 'image': {
        // 多会话广播（host withSid 约定）：非当前会话忽略。
        if (ev.sessionId && ev.sessionId !== get().sessionId) break
        const src = imageSrc(ev.data, ev.mimeType)
        if (!src) break
        const sealed = sealThought(get())
        const { openAssistantId, entries } = sealed
        const img = { data: src, mimeType: ev.mimeType }
        if (openAssistantId && ev.role !== 'user') {
          set({
            ...sealed,
            conn: 'busy',
            phaseText: 'Responding…',
            awaitingNext: false,
            entries: entries.map((e) =>
              e.id === openAssistantId && e.kind === 'assistant'
                ? { ...e, images: [...(e.images ?? []), img] }
                : e,
            ),
          })
          break
        }
        // Text echoes clear pendingOptimisticUserId before image blocks arrive.
        // Match local previews once each, even for repeated identical files.
        const pendingId = get().pendingOptimisticUserId
        const user = pendingId ? entries.find(e => e.id === pendingId) : entries.at(-1)
        if (user?.kind === 'user' && ev.role !== 'assistant') {
          const images = user.images ?? []
          const match = images.findIndex(image => image.pendingEcho && image.data === src)
          if (match >= 0 || pendingId) {
            const next = images.slice()
            if (match >= 0) next[match] = { ...img, name: images[match].name }
            else next.push(img)
            set({
              ...sealed,
              openAssistantId: undefined,
              entries: entries.map(e => e === user ? { ...user, images: next } : e),
            })
            break
          }
        }
        set({
          ...sealed,
          openAssistantId: undefined,
          entries: [
            ...entries,
            {
              id: nid(),
              kind: 'image',
              role: ev.role,
              data: src,
              mimeType: ev.mimeType,
              ts: ev.ts ?? Date.now(),
            },
          ],
        })
        break
      }
      case 'chunk': {
        // 多会话广播（host withSid 约定）：非当前会话忽略。
        if (ev.sessionId && ev.sessionId !== get().sessionId) break
        if (rejectClosedTurnAgentOutput(set, get, ev)) break
        prepareAgentStream(set, get, ev.streamStartMs)
        // 权威回合开始修正（队列收养回合的本地锚定误差，见
        // adoptLiveTurnStart）。
        adoptLiveTurnStart(set, get, ev)
        const text = ev.text || ''
        const ts = ev.ts ?? Date.now()
        // A same-stream thought may be followed by assistant text and then
        // more thought text. Keep the thought pointer alive in that case so
        // the later thought chunk continues the same scrollback block.
        const current = get()
        const incomingStreamStart = finiteStreamStart(ev.streamStartMs)
        const keepThoughtOpen =
          incomingStreamStart != null &&
          current.currentStreamStartMs === incomingStreamStart &&
          current.openThoughtId != null &&
          current.entries.some(
            (e) => e.id === current.openThoughtId && e.kind === 'thought',
          )
        const sealed = keepThoughtOpen
          ? {
              entries: current.entries,
              openAssistantId: current.openAssistantId,
              openThoughtId: current.openThoughtId,
              liveStream: current.liveStream,
            }
          : sealThought(current)
        const { openAssistantId } = sealed
        if (openAssistantId) {
          // 已有回答条目：文本只进合并缓冲（rAF 统一落库，见
          // appendStreamBuf）。sealThought 若刚收口思考，先把结果落库，
          // 否则 entries / openThoughtId 的更新会被丢掉。
          if (
            sealed.entries !== get().entries ||
            sealed.openThoughtId !== get().openThoughtId ||
            sealed.liveStream !== get().liveStream
          ) {
            set({ ...get(), ...sealed })
          }
          // 同流 thinking → answer：视觉收口思考（指针保留、参与集合
          // 不动），回答行接管直播——否则上一条 thinking 整段回答期间
          // 都挂着 "Thinking…"。后续 thinking chunk 由 resume 路径重开。
          const visuallySealed = sealThoughtVisual(get())
          if (visuallySealed !== get()) set(visuallySealed)
          appendStreamBuf(set, get, 'assistant', text)
        } else {
          // 空白首包不建空壳——纯换行/空格不是回答。后续真正文再开行。
          if (!text.trim()) break
          // 指针已空但 liveStream 仍挂着上一段：先写回，再开新行。
          // 写回即收口：被打断的 assistant 流当场结束（同 sealedForeignLive）。
          let base = { ...get(), ...sealed }
          if (base.liveStream) {
            const foreignId = base.liveStream.entryId
            base = flushLiveStream(base)
            base = {
              ...base,
              entries: base.entries.map((e) =>
                e.id === foreignId && e.kind === 'assistant'
                  ? { ...e, streaming: false }
                  : e,
              ),
            }
          }
          // 同流 thinking → answer 首包：视觉收口思考（指针保留），回答行
          // 开新条目——同 Path B，上一条 thinking 不能整段回答期间挂
          // "Thinking…"。
          base = sealThoughtVisual(base)
          const id = nid()
          set({
            ...base,
            conn: 'busy',
            phaseText: 'Responding…',
            awaitingNext: false,
            openAssistantId: id,
            // Keep a same-stream thought alive across an interleaved assistant
            // chunk; a later thought chunk will append to that same entry.
            openThoughtId: keepThoughtOpen ? base.openThoughtId : undefined,
            entries: [
              ...base.entries,
              { id, kind: 'assistant', text: '', streaming: true, ts },
            ],
            liveStream: { entryId: id, text },
          })
        }
        break
      }
      case 'thought': {
        // 多会话广播（host withSid 约定）：非当前会话忽略。
        if (ev.sessionId && ev.sessionId !== get().sessionId) break
        if (rejectClosedTurnAgentOutput(set, get, ev)) break
        prepareAgentStream(set, get, ev.streamStartMs)
        // 权威回合开始修正（队列收养回合的本地锚定误差，见
        // adoptLiveTurnStart）。
        adoptLiveTurnStart(set, get, ev)
        const text = ev.text || ''
        if (!text) {
          if (!ev.thoughtId) break
          flushStreamBuf(set, get)
          const state = get()
          const open = state.entries.find(e => e.id === state.openThoughtId)
          const closing = open?.kind === 'thought' && open.thoughtId === ev.thoughtId
          const base = closing ? flushLiveStream(state) : state
          set({
            liveStream: base.liveStream,
            openThoughtId: closing ? undefined : base.openThoughtId,
            entries: completeThought(base.entries, ev),
          })
          break
        }
        const elapsedMs = thoughtElapsedMs(ev)
        if (ev.thoughtId && elapsedMs != null) {
          const { entries } = get()
          const completed = completeThought(entries, ev)
          if (completed !== entries) {
            set({ entries: completed })
            break
          }
        }
        // Multiple reasoning items can share the same turn stream. Commit any
        // buffered deltas to the old item before opening the next one.
        const current = get()
        const openEntry = current.openThoughtId && current.entries.findLast(
          (e): e is Extract<ScrollEntry, { kind: 'thought' }> =>
            e.id === current.openThoughtId && e.kind === 'thought',
        )
        if (openEntry && openEntry.thoughtId !== ev.thoughtId) {
          flushStreamBuf(set, get)
          set(sealThought(get()))
        }

        // Same streamStartMs may legally transition assistant → thought.
        // Commit the assistant's pending live text, but keep its pointer open
        // so a later assistant chunk returns to the same entry. A changed
        // streamStartMs was already sealed by prepareAgentStream above.
        let base = get()
        if (base.liveStream && base.liveStream.entryId !== base.openThoughtId) {
          base = flushLiveStream(base)
          set(base)
        }
        let openThoughtId = base.openThoughtId
        const preserveAssistant =
          finiteStreamStart(ev.streamStartMs) != null && base.openAssistantId != null

        // If placeholder missing (reconnect mid-turn / first thought chunk),
        // create one. Invariant: entry.text stays empty during streaming;
        // ALL in-flight text lives in liveStream.
        if (!openThoughtId || !openEntry) {
          // 仅新建思考行时才需要同步同流回答的状态。后续分片直接进帧缓冲。
          const entries = preserveAssistant
            ? base.entries.map((e) =>
                e.id === base.openAssistantId && e.kind === 'assistant'
                  ? { ...e, streaming: true }
                  : e,
              )
            : base.entries
          const id = nid()
          openThoughtId = id
          // 同一条流里「回答正文先落、尾段思考后到」（agent 把最后一段推理
          // 排在回答之后）：思考块插到该回答之前，与 TUI 表头在上、回答在
          // 下的观感一致；否则同源倒序——回答在上、它的推理在下。
          // 判定读已落库的 entry.text：上面 flushLiveStream 已把在途正文
          // 并入条目（流式期间正文只住在 liveStream）。
          const answerIdx = preserveAssistant
            ? entries.findIndex((e) => e.id === base.openAssistantId)
            : -1
          const answerEntry = answerIdx >= 0 ? entries[answerIdx] : undefined
          const answerStarted =
            answerEntry?.kind === 'assistant' && answerEntry.text.trim() !== ''
          const thoughtEntry = {
            id,
            kind: 'thought' as const,
            text: '',
            displayMode: 'expanded' as const,
            streaming: true,
            thoughtId: ev.thoughtId,
            ...(ev.streamStartMs != null ? { streamStartMs: ev.streamStartMs } : {}),
            startedAt: thoughtStartedAt(ev),
            elapsedMs,
            ...(ev.liteOmitted ? { liteOmitted: ev.liteOmitted } : {}),
            // 回放页按 msgSeq 排序会把它排回回答之后（到达序），组装尾部
            // 依此字段再搬一次，见 historyPage.applyThoughtHoist。
            ...(answerStarted ? { hoistBeforeAnswerId: base.openAssistantId! } : {}),
          }
          set({
            ...base,
            conn: 'busy',
            phaseText: 'Thinking…',
            awaitingNext: false,
            openThoughtId,
            // Preserve openAssistantId for assistant → thought → assistant
            // interleaving within one generation stream.
            openAssistantId: preserveAssistant ? base.openAssistantId : undefined,
            entries: answerStarted
              ? [
                  ...entries.slice(0, answerIdx),
                  thoughtEntry,
                  ...entries.slice(answerIdx),
                ]
              : [...entries, thoughtEntry],
            // Seed liveStream with the first chunk; later deltas append via
            // rAF and sealThought moves the complete text into the entry.
            liveStream: {
              entryId: id,
              text,
            },
          })
          assertStreamInvariants(get(), 'thought:first')
          break
        }

        // Existing thought: text goes through the frame coalescing buffer.
        // 若条目被同流 answer 视觉收口过（sealThoughtVisual），先重新
        // 打开并展开正文——指针一直活着，续写仍进
        // 同一条目；不重开的话 rAF flush 会把 liveStream 挂到非流式
        // 条目上，正文也不会渲染。
        if (!openEntry.streaming) {
          set({
            ...get(),
            entries: get().entries.map((e) =>
              e.id === openThoughtId && e.kind === 'thought'
                ? {
                    ...e,
                    streaming: true,
                    displayMode: 'expanded',
                    startedAt: thoughtStartedAt(ev, e.startedAt ?? Date.now()),
                    elapsed: undefined,
                    finishedAt: undefined,
                  }
                : e,
            ),
          })
        }
        appendStreamBuf(set, get, 'thought', text, elapsedMs)
        break
      }
    default:
      return false
  }
  return true
}
