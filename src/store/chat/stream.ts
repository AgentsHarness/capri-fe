import { paneService } from '../paneScope'
import type { AcpEvent, ScrollEntry } from '../../api/types'
import type { ChatState, SetState } from './types'
import { formatElapsed } from './format'


// ── 流式文本合并缓冲（rAF flush）────────────────────────────
// Pipeline: SSE → streamBuf (rAF) → liveStream → flushLiveStream → entry.text
//
// 移动端思考/回答流渲染卡顿主因：每个 SSE chunk 一次 set() + 一次完整
// 渲染 + 两次强制布局。chunk 文本先落进模块级缓冲，requestAnimationFrame
// 统一落库（每帧至多一次 set()）。顺序保证：handleEvent 入口对"非同类
// 流式事件"强制先 flush——tool_call/chunk/回合终态等收口类事件处理前，
// 缓冲的思考文本必已写入 liveStream（再由边界路径 flushLiveStream 入条目）。
export type StreamBufKind = 'thought' | 'assistant'

export function flushLiveStream(s: ChatState): ChatState {
  const ls = s.liveStream
  if (!ls) return s
  if (
    import.meta.env.DEV &&
    typeof performance !== 'undefined' &&
    typeof performance.mark === 'function'
  ) {
    try {
      performance.mark('acp:stream-seal', {
        detail: { textLen: ls.text.length, entryId: ls.entryId },
      })
    } catch {
      // ignore mark option failures
    }
  }
  // 活动流通常在末尾，工具和思考交错时仍按 id 定位。
  const index = s.entries.findLastIndex(e => e.id === ls.entryId)
  const entry = s.entries[index]
  if (!entry || !('text' in entry)) return { ...s, liveStream: null }
  return {
    ...s,
    liveStream: null,
    entries: s.entries.with(index, {
      ...entry,
      text: entry.text + ls.text,
      // Last chunk wins (TUI tracker updates on every chunk).
      ...(ls.elapsedMs != null ? { elapsedMs: ls.elapsedMs } : {}),
    }),
  }
}

/**
 * Seal an open assistant stream mid-turn (tool_call / plan / send interrupt).
 * Merges liveStream text into its entry via flushLiveStream (once — no
 * double-append), clears openAssistantId, and sets streaming:false on the
 * assistant entry. Idempotent when no assistant is open. Does NOT seal
 * thoughts — callers chain sealThought when needed.
 * settleTurnEntries remains the turn-end path (also sets streaming:false;
 * safe / idempotent).
 */
export function sealAssistantStream(s: ChatState): ChatState {
  s = flushLiveStream(s)
  if (!s.openAssistantId) {
    return s.openAssistantId === undefined
      ? s
      : { ...s, openAssistantId: undefined }
  }
  const id = s.openAssistantId
  const index = s.entries.findLastIndex(e => e.id === id)
  const existing = s.entries[index]
  // 空壳（从未落到正文、也无图）与空 Thinking… 一样整行丢掉。
  if (existing?.kind === 'assistant' && isEmptyAssistant(existing)) {
    return {
      ...s,
      openAssistantId: undefined,
      liveStream: s.liveStream?.entryId === id ? null : s.liveStream,
      entries: s.entries.filter((e) => e.id !== id),
    }
  }
  const next: ChatState = {
    ...s,
    openAssistantId: undefined,
    // liveStream already cleared by flushLiveStream; if a foreign stream
    // somehow remained (should not), drop only if it still targets us.
    liveStream:
      s.liveStream?.entryId === id ? null : s.liveStream,
    entries: existing?.kind === 'assistant'
      ? s.entries.with(index, { ...existing, streaming: false })
      : s.entries,
  }
  assertStreamInvariants(next, 'sealAssistantStream')
  return next
}

/** 无正文、无内嵌图的回答行——不应留在 scrollback。 */
export function isEmptyAssistant(
  e: Extract<ScrollEntry, { kind: 'assistant' }>,
): boolean {
  return !e.text.trim() && !(e.images && e.images.length > 0)
}

/**
 * DEV-only stream invariant checks. No-op in production. Never throws —
 * console.warn only so a bad state is visible without breaking the turn.
 */
export function assertStreamInvariants(s: ChatState, where?: string): void {
  if (!import.meta.env.DEV) return
  const tag = where ?? '?'
  const ls = s.liveStream
  if (!ls) return
  const entry = s.entries.findLast((e) => e.id === ls.entryId)
  if (!entry) {
    console.warn(
      `[acp stream] liveStream.entryId missing entry (${tag})`,
      ls.entryId,
    )
    return
  }
  if (entry.kind !== 'thought' && entry.kind !== 'assistant') {
    console.warn(
      `[acp stream] liveStream targets non-stream kind (${tag})`,
      entry.kind,
      ls.entryId,
    )
    return
  }
  // Prefer warn over hard fail for brief seal/race windows.
  if ('streaming' in entry && entry.streaming !== true) {
    console.warn(
      `[acp stream] liveStream targets non-streaming entry (${tag})`,
      ls.entryId,
    )
  }
  // streamBuf still holding a different kind while liveStream is set is
  // checked at flushStreamBuf time (module state not visible here).
}

type ThoughtEntry = Extract<ScrollEntry, { kind: 'thought' }>
type ThoughtEvent = Extract<AcpEvent, { type: 'thought' }>

/** Older hosts also send elapsedMs for the entire stream. Only trust item timestamps. */
export function thoughtElapsedMs(ev: ThoughtEvent): number | undefined {
  const { thoughtStartMs: start, thoughtEndMs: end } = ev
  if (start == null || end == null || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return
  return start > 0 && end > start ? end - start : undefined
}

export function thoughtStartedAt(ev: ThoughtEvent, fallback = Date.now()): number {
  if (ev.thoughtStartMs != null && Number.isSafeInteger(ev.thoughtStartMs) && ev.thoughtStartMs > 0) {
    return ev.thoughtStartMs
  }
  return fallback
}

export function finishThought(entry: ThoughtEntry): ThoughtEntry {
  return {
    ...entry,
    streaming: false,
    elapsed: entry.elapsedMs != null ? formatElapsed(entry.elapsedMs) : undefined,
    ...(entry.foldPinned ? {} : { displayMode: 'collapsed' }),
    finishedAt: Date.now(),
  }
}

/** A completion can arrive after another item has already taken over the stream. */
export function completeThought(items: ScrollEntry[], ev: ThoughtEvent): ScrollEntry[] {
  if (!ev.thoughtId) return items
  const index = items.findLastIndex(e =>
    e.kind === 'thought' && e.thoughtId === ev.thoughtId &&
    (e.streamStartMs == null || ev.streamStartMs == null || e.streamStartMs === ev.streamStartMs),
  )
  const entry = items[index]
  if (entry?.kind !== 'thought') return items
  // DSH can send the last few characters after a timing-only completion.
  // Append to the closed row without taking the stream back from the answer.
  if (ev.text) {
    if (entry.streaming) return items
    return items.with(index, { ...entry, text: entry.text + ev.text })
  }
  const elapsedMs = thoughtElapsedMs(ev) ?? entry.elapsedMs
  return items.with(index, finishThought({ ...entry, elapsedMs }))
}

/**
 * Finish an open thought block when content moves on.
 * Empty placeholder (busy fired but no thought chunks) is removed entirely.
 */
export function sealThought(
  s: ChatState,
): Pick<ChatState, 'entries' | 'openAssistantId' | 'openThoughtId' | 'liveStream'> {
  // Live-streamed thought text lives OUT of entries — merge it in before
  // the empty-placeholder check and the finish bookkeeping.
  if (s.openThoughtId && s.liveStream?.entryId === s.openThoughtId) {
    s = flushLiveStream(s)
  }
  if (!s.openThoughtId) {
    return {
      entries: s.entries,
      openAssistantId: s.openAssistantId,
      openThoughtId: s.openThoughtId,
      liveStream: s.liveStream,
    }
  }
  const tid = s.openThoughtId
  const index = s.entries.findLastIndex(e => e.id === tid)
  const existing = s.entries[index]
  // Drop empty Thinking… placeholder if agent never sent thought chunks
  // (after flush, sealed text is on the entry — empty means no chunks).
  if (existing?.kind === 'thought' && !existing.text.trim()) {
    return {
      openAssistantId: s.openAssistantId,
      openThoughtId: undefined,
      liveStream: s.liveStream,
      entries: s.entries.filter((e) => e.id !== tid),
    }
  }
  return {
    openAssistantId: s.openAssistantId,
    openThoughtId: undefined,
    liveStream: s.liveStream,
    entries: existing?.kind === 'thought'
      ? s.entries.with(index, finishThought(existing))
      : s.entries,
  }
}

/**
 * Visual seal of a thought whose pointer must stay alive: same-stream
 * thinking → answer transition (userStream chunk 分支的 keepThoughtOpen
 * 路径）。条目侧与 sealThought 同款（streaming:false / elapsed /
 * collapsed / finishedAt），但 openThoughtId 保留——后续 thought chunk
 * 由 resume 路径重新打开并续写同一条目。空壳（无正文，无可续写）整行
 * 丢掉并清指针，与 sealThought 的空占位处理一致。无正在流式的思考时
 * 原样返回同一引用——逐 chunk 调用不会制造 entries 新引用。
 */
export function sealThoughtVisual(s: ChatState): ChatState {
  const tid = s.openThoughtId
  if (!tid) return s
  const index = s.entries.findLastIndex((e) => e.id === tid)
  const existing = index >= 0 ? s.entries[index] : undefined
  if (existing?.kind !== 'thought') return s
  if (!existing.streaming) return s
  const flushed = s.liveStream?.entryId === tid ? flushLiveStream(s) : s
  const flushedIndex = flushed.entries.findLastIndex((e) => e.id === tid)
  const flushedEntry = flushedIndex >= 0 ? flushed.entries[flushedIndex] : undefined
  // After flush the sealed text sits on the entry; empty means no chunks
  // ever arrived — nothing to resume, drop the placeholder entirely.
  if (flushedEntry?.kind !== 'thought' || !flushedEntry.text.trim()) {
    return {
      ...flushed,
      openThoughtId: undefined,
      entries: flushed.entries.filter((e) => e.id !== tid),
    }
  }
  return {
    ...flushed,
    entries: flushed.entries.with(flushedIndex, finishThought(flushedEntry)),
  }
}

export const streamFor = paneService(() => {
  let streamBufText = ''
  let streamBufKind: StreamBufKind | null = null
  let streamBufRaf: number | null = null
  /** 缓冲内 chunk 携带的 elapsedMs（replay），flush 时"最后一个 chunk 生效"。 */
  let streamBufElapsedMs: number | undefined
  /** DEV: chunks coalesced into the current streamBuf frame (perf.mark detail). */
  let streamBufChunkCount = 0

  /** 追加一段流式文本到合并缓冲；首次追加时调度 rAF flush。 */
  function appendStreamBuf(
    set: SetState,
    get: () => ChatState,
    kind: StreamBufKind,
    text: string,
    elapsedMs?: number,
  ): void {
    if (!text) return
    // 缓冲里是另一种流（异常交错，如回答中回补思考）：先落库保序。
    if (streamBufKind != null && streamBufKind !== kind) flushStreamBuf(set, get)
    streamBufText += text
    streamBufKind = kind
    streamBufChunkCount++
    if (elapsedMs != null) streamBufElapsedMs = elapsedMs
    if (streamBufRaf == null) {
      streamBufRaf = requestAnimationFrame(() => {
        streamBufRaf = null
        flushStreamBuf(set, get)
      })
    }
  }

  /**
   * 把缓冲的流式文本一次性落库（每帧至多一次）。目标条目已被收口/清除时
   * 丢弃缓冲（stop/会话切换后的残留文本不应再入 scrollback）。
   * 落库目标 = liveStream（不直接写 entry.text）。
   */
  function flushStreamBuf(set: SetState, get: () => ChatState): void {
    const text = streamBufText
    const kind = streamBufKind
    if (!text || !kind) return
    const bufElapsedMs = streamBufElapsedMs
    const chunkCount = streamBufChunkCount
    streamBufText = ''
    streamBufKind = null
    streamBufElapsedMs = undefined
    streamBufChunkCount = 0
    if (streamBufRaf != null) {
      cancelAnimationFrame(streamBufRaf)
      streamBufRaf = null
    }
    const dev = import.meta.env.DEV
    if (
      dev &&
      typeof performance !== 'undefined' &&
      typeof performance.mark === 'function'
    ) {
      try {
        performance.mark('acp:stream-flush', {
          detail: { textLen: text.length, kind, chunks: chunkCount },
        })
      } catch {
        // Older engines may reject mark options; ignore.
      }
    }
    let s = get()
    const openId = kind === 'thought' ? s.openThoughtId : s.openAssistantId
    // liveStream 还挂在另一条上时先写回，禁止用本段缓冲覆盖对方正文。
    // 同一生成流的 assistant → thought 切换保留 assistant 指针；显式
    // 流边界和工具/回合收口再结束它。
    if (s.liveStream && s.liveStream.entryId !== openId) {
      const foreignId = s.liveStream.entryId
      s = flushLiveStream(s)
      const foreignIdx = s.entries.findLastIndex((e) => e.id === foreignId)
      const foreignEntry = foreignIdx >= 0 ? s.entries[foreignIdx] : undefined
      set({
        entries:
          foreignEntry?.kind === 'assistant'
            ? s.entries.with(foreignIdx, {
                ...foreignEntry,
                // A thought from the same agent stream temporarily owns
                // liveStream, but the assistant entry remains logically open.
                streaming: kind === 'thought' && s.openAssistantId === foreignId,
              })
            : s.entries,
        liveStream: s.liveStream,
      })
      s = get()
    }
    if (kind === 'thought') {
      const openThoughtId = s.openThoughtId
      if (
        !openThoughtId ||
        s.entries.findLast((e) => e.id === openThoughtId)?.kind !== 'thought'
      ) {
        // 已收口/被清除：丢弃缓冲文本。
        return
      }
      const prevElapsedMs =
        s.liveStream?.entryId === openThoughtId ? s.liveStream.elapsedMs : undefined
      const nextElapsedMs = bufElapsedMs ?? prevElapsedMs
      set({
        conn: 'busy',
        phaseText: 'Thinking…',
        awaitingNext: false,
        openThoughtId,
        // The assistant pointer stays open when this thought belongs to the
        // same generation stream; it is cleared by an explicit stream boundary
        // or tool/turn seal instead.
        openAssistantId: s.openAssistantId,
        // 只有正在流的行经 liveText 重渲染——分组/折叠/memo 全跳过。
        liveStream: {
          entryId: openThoughtId,
          text:
            (s.liveStream?.entryId === openThoughtId ? s.liveStream.text : '') +
            text,
          // Last chunk wins (TUI tracker updates on every chunk).
          ...(nextElapsedMs != null ? { elapsedMs: nextElapsedMs } : {}),
        },
      })
      assertStreamInvariants(get(), 'flushStreamBuf:thought')
      return
    }
    // assistant
    const openAssistantId = s.openAssistantId
    if (
      !openAssistantId ||
      s.entries.findLast((e) => e.id === openAssistantId)?.kind !== 'assistant'
    ) {
      return // 已收口：丢弃缓冲文本。
    }
    set({
      conn: 'busy',
      phaseText: 'Responding…',
      awaitingNext: false,
      openAssistantId,
      liveStream: {
        entryId: openAssistantId,
        text:
          (s.liveStream?.entryId === openAssistantId ? s.liveStream.text : '') +
          text,
      },
    })
    assertStreamInvariants(get(), 'flushStreamBuf:assistant')
  }

  /** 会话/历史切换：丢弃未落库的流式文本与字符统计。 */
  function clearStreamBuf(): void {
    streamBufText = ''
    streamBufKind = null
    streamBufElapsedMs = undefined
    streamBufChunkCount = 0
    if (streamBufRaf != null) {
      cancelAnimationFrame(streamBufRaf)
      streamBufRaf = null
    }
  }


  /**
   * Flush the rAF stream buffer when the next event is not the same kind.
   *
   * 同类流式事件（thought→thought / chunk→chunk）**必须**继续攒进缓冲，
   * 否则 rAF 合帧完全失效：每个 chunk 都同步 flush 一次 = 每个 chunk 一次
   * set() + 一次整树渲染，正是本模块要消除的移动端卡顿。异类流（thought
   * ↔ assistant）与一切非流式事件（tool_call / 回合终态 / …）在处理前
   * 必须先落库，保证 scrollback 顺序（见模块头「顺序保证」）。
   *
   * 同类不 flush 的前提由调用方保证：prepareAgentStream 在 streamStartMs
   * 变化（生成流切换）时自己先 flushStreamBuf 再收口旧流。
   */
  function flushStreamBufBeforeEvent(
    set: SetState,
    get: () => ChatState,
    ev: AcpEvent,
  ): void {
    const incoming: StreamBufKind | null =
      ev.type === 'thought' ? 'thought' : ev.type === 'chunk' ? 'assistant' : null
    if (incoming == null) {
      if (streamBufText !== '') flushStreamBuf(set, get)
      return
    }
    if (streamBufKind != null && streamBufKind !== incoming) {
      flushStreamBuf(set, get)
    }
  }

  return { appendStreamBuf, flushStreamBuf, clearStreamBuf, flushStreamBufBeforeEvent }
})

export const { appendStreamBuf, flushStreamBuf, clearStreamBuf, flushStreamBufBeforeEvent } = streamFor()
