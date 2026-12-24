import { describe, expect, it, vi } from 'vitest'
import { flushStreamBuf } from '../stream'
import { handleUserStreamEvent } from './userStream'
import { handleToolEvent } from './tools'
import { handleTurnEndEvent } from './turnEnd'
import type { AcpEvent, ScrollEntry } from '../../../api/types'
import type { ChatState, SetState } from '../types'

function makeStore(initial: Partial<ChatState> = {}) {
  let state = { entries: [], ...initial } as ChatState
  const set = vi.fn(
    (patch: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
      state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) }
    },
  )
  const get = () => state
  return { set: set as unknown as SetState, get, state: () => state }
}

const thought = (text: string, streamStartMs = 1000): AcpEvent =>
  ({ type: 'thought', text, streamStartMs }) as AcpEvent
const chunk = (text: string, streamStartMs = 1000): AcpEvent =>
  ({ type: 'chunk', text, streamStartMs }) as AcpEvent

const thoughtOf = (s: ChatState) =>
  s.entries.find(
    (e): e is Extract<ScrollEntry, { kind: 'thought' }> => e.kind === 'thought',
  )
const assistantOf = (s: ChatState) =>
  s.entries.find(
    (e): e is Extract<ScrollEntry, { kind: 'assistant' }> => e.kind === 'assistant',
  )
/** 渲染态正文 = 已落库 text + 仍挂在 liveStream 的在途文本。 */
const rendered = (s: ChatState, e: ScrollEntry): string =>
  ('text' in e ? e.text : '') +
  (s.liveStream?.entryId === e.id ? s.liveStream.text : '')

describe('userStream — runningHook 释放', () => {
  const hookState = {
    eventName: 'pre_tool_use',
    toolName: 'bash',
    count: 1,
    startedAt: Date.now(),
  }

  it('首个回答 chunk 解除 hook 等待态', () => {
    const { set, get, state } = makeStore({ sessionId: 's1', runningHook: hookState })
    handleUserStreamEvent(set, get, chunk('hi'))
    expect(state().runningHook).toBeNull()
  })

  it('首个思考 chunk 同样解除', () => {
    const { set, get, state } = makeStore({ sessionId: 's1', runningHook: hookState })
    handleUserStreamEvent(set, get, thought('hmm'))
    expect(state().runningHook).toBeNull()
  })

  it('外来会话的输出不解除本会话等待态', () => {
    const { set, get, state } = makeStore({ sessionId: 's1', runningHook: hookState })
    handleUserStreamEvent(set, get, {
      type: 'chunk',
      text: 'other',
      sessionId: 'other',
    } as AcpEvent)
    expect(state().runningHook).toEqual(hookState)
  })

  it('开闸前就已排队的正文不解除 —— 时间戳不晚于批次开始（TUI chunk_predates_hook_batch）', () => {
    const gated = { ...hookState, startedAt: 5_000, startedAtMs: 1_000 }
    // 闸门打开那一刻 shell 缓冲里已有的正文（stamp <= 批次开始）不是
    // 「回合继续」的证据。
    const before = makeStore({ sessionId: 's1', runningHook: gated })
    handleUserStreamEvent(before.set, before.get, {
      type: 'chunk',
      text: 'straggler',
      agentTimestampMs: 1_000,
    } as AcpEvent)
    expect(before.state().runningHook).toEqual(gated)

    const earlier = makeStore({ sessionId: 's1', runningHook: gated })
    handleUserStreamEvent(earlier.set, earlier.get, {
      type: 'thought',
      text: 'trailing',
      agentTimestampMs: 998,
    } as AcpEvent)
    expect(earlier.state().runningHook).toEqual(gated)

    // 批次开始之后产生的正文才是「shell 已经走过闸门」，释放它。
    const after = makeStore({ sessionId: 's1', runningHook: gated })
    handleUserStreamEvent(after.set, after.get, {
      type: 'chunk',
      text: 'after',
      agentTimestampMs: 1_001,
    } as AcpEvent)
    expect(after.state().runningHook).toBeNull()
  })

  it('缺任一侧时间戳时退回立即释放（旧 shell / 旧 host）', () => {
    // 批次没带 agent 时间戳。
    const noBatchStamp = makeStore({
      sessionId: 's1',
      runningHook: { ...hookState, startedAt: 5_000 },
    })
    handleUserStreamEvent(noBatchStamp.set, noBatchStamp.get, {
      type: 'chunk',
      text: 'x',
      agentTimestampMs: 1,
    } as AcpEvent)
    expect(noBatchStamp.state().runningHook).toBeNull()

    // 正文没带 agent 时间戳。
    const noChunkStamp = makeStore({
      sessionId: 's1',
      runningHook: { ...hookState, startedAt: 5_000, startedAtMs: 1_000 },
    })
    handleUserStreamEvent(noChunkStamp.set, noChunkStamp.get, {
      type: 'chunk',
      text: 'y',
    } as AcpEvent)
    expect(noChunkStamp.state().runningHook).toBeNull()
  })
})

describe('userStream — 同流 thinking → answer 切换', () => {
  it('首包修正回合时间，同一帧重复带戳的思考分片合并后再通知订阅者', () => {
    const { set, get } = makeStore({ turnStartedAt: 900 })
    const send = (text: string) => handleUserStreamEvent(set, get, {
      type: 'thought', text, streamStartMs: 1000, turnStartMs: 800,
    })
    send('一')
    const first = get()
    expect(first.turnStartedAt).toBe(800)
    send('二')
    send('三')
    const buffered = get()
    flushStreamBuf(set, get)
    expect(buffered).toBe(first)
    expect(get().entries).toBe(first.entries)
    expect(get().liveStream?.text).toBe('一二三')
  })

  it('回答首包收口思考，缺少单段时间时隐藏耗时并保留指针', () => {
    const { set, get, state } = makeStore({ sessionId: 's1' })
    const dispatch = (ev: AcpEvent) => {
      flushStreamBuf(set, get)
      handleUserStreamEvent(set, get, ev)
    }
    dispatch(thought('hmm'))
    expect(thoughtOf(state())).toMatchObject({ streaming: true, displayMode: 'expanded' })

    dispatch(chunk('Answer'))
    const s = state()
    const t = thoughtOf(s)
    // 收口：不再挂 "Thinking…"，按 sealThought 同款冻结
    expect(t).toMatchObject({ streaming: false, displayMode: 'collapsed' })
    expect(t?.elapsed).toBeUndefined()
    expect(t?.text).toContain('hmm')
    expect(t?.finishedAt).toBeTruthy()
    // 指针保留（交错思考可续写同一条目），回答行打开
    expect(s.openThoughtId).toBe(t?.id)
    expect(s.openAssistantId).toBeTruthy()
    expect(assistantOf(s)).toMatchObject({ streaming: true })
  })

  it('后续回答 chunk 不再触碰思考条目', () => {
    const { set, get, state } = makeStore({ sessionId: 's1' })
    const dispatch = (ev: AcpEvent) => {
      flushStreamBuf(set, get)
      handleUserStreamEvent(set, get, ev)
    }
    dispatch(thought('hmm'))
    dispatch(chunk('Answer'))
    const afterFirst = thoughtOf(state())
    dispatch(chunk(' more'))
    dispatch(chunk('!'))
    const s = state()
    expect(thoughtOf(s)).toBe(afterFirst)
    expect(thoughtOf(s)).toMatchObject({ streaming: false })
  })

  it('思考恢复：续写同一条目并重新打开', () => {
    const { set, get, state } = makeStore({ sessionId: 's1' })
    const dispatch = (ev: AcpEvent) => {
      flushStreamBuf(set, get)
      handleUserStreamEvent(set, get, ev)
    }
    dispatch(thought('hmm'))
    dispatch(chunk('Answer'))
    const idBefore = thoughtOf(state())?.id

    dispatch(thought(' more'))
    let s = state()
    const t = thoughtOf(s)
    // 同一条目续写，不另起新行；重新打开为流式展开态
    expect(s.entries.filter((e) => e.kind === 'thought')).toHaveLength(1)
    expect(t?.id).toBe(idBefore)
    expect(t).toMatchObject({ streaming: true, displayMode: 'expanded' })
    expect(t?.elapsed).toBeUndefined()
    expect(t?.finishedAt).toBeUndefined()
    // assistant 指针与行保持活跃（preserveAssistant）
    expect(s.openAssistantId).toBeTruthy()
    expect(assistantOf(s)).toMatchObject({ streaming: true })

    flushStreamBuf(set, get)
    expect(rendered(state(), thoughtOf(state())!)).toBe('hmm more')
    expect(state().openThoughtId).toBe(idBefore)
  })

  it('同流交错续写缺失时间戳时保留已知耗时，有新时间时再更新', () => {
    const { set, get } = makeStore({ sessionId: 's1' })
    const send = (ev: AcpEvent) => {
      flushStreamBuf(set, get)
      handleUserStreamEvent(set, get, ev)
    }
    const timed = { type: 'thought' as const, streamStartMs: 1000, thoughtStartMs: 1000 }
    send({ ...timed, text: '甲', thoughtEndMs: 3000 })
    send(chunk('回答'))
    send(thought('乙'))
    send(chunk('继续'))
    expect(thoughtOf(get())).toMatchObject({ text: '甲乙', elapsed: '2.0s', streaming: false })
    send({ ...timed, text: '丙', thoughtEndMs: 4600 })
    send(chunk('结束'))
    expect(thoughtOf(get())).toMatchObject({ text: '甲乙丙', elapsed: '3.6s', streaming: false })
  })

  it('DSH 迟到的思考后缀追加到已收口的行，回答继续流式输出', () => {
    const { set, get } = makeStore({ sessionId: 's1' })
    const base = { type: 'thought' as const, thoughtId: 'a:reasoning:0', streamStartMs: 1000, thoughtStartMs: 1000 }
    handleUserStreamEvent(set, get, { ...base, text: '甲' })
    handleUserStreamEvent(set, get, { ...base, text: '', thoughtEndMs: 3000 })
    handleUserStreamEvent(set, get, chunk('回答'))
    const live = get().liveStream
    handleUserStreamEvent(set, get, { ...base, text: '乙', thoughtEndMs: 3000 })
    expect(get().entries.filter(e => e.kind === 'thought')).toMatchObject([
      { text: '甲乙', elapsed: '2.0s', streaming: false },
    ])
    expect(get().openThoughtId).toBeUndefined()
    expect(get().liveStream).toBe(live)
    handleUserStreamEvent(set, get, chunk('继续'))
    flushStreamBuf(set, get)
    expect(rendered(get(), assistantOf(get())!)).toBe('回答继续')
  })

  it('answer → thought → answer 来回切换：每段都正确收口/重开', () => {
    const { set, get, state } = makeStore({ sessionId: 's1' })
    const dispatch = (ev: AcpEvent) => {
      flushStreamBuf(set, get)
      handleUserStreamEvent(set, get, ev)
    }
    dispatch(thought('a'))
    dispatch(chunk('A'))
    dispatch(thought('b'))
    dispatch(chunk('B'))
    dispatch(chunk('C'))
    const s = state()
    // 各一段思考一条目、一条回答行；思考最终随最后一次 answer 收口
    expect(s.entries.filter((e) => e.kind === 'thought')).toHaveLength(1)
    expect(s.entries.filter((e) => e.kind === 'assistant')).toHaveLength(1)
    expect(thoughtOf(s)).toMatchObject({ streaming: false, displayMode: 'collapsed' })
    expect(thoughtOf(s)?.text).toBe('ab')
    expect(s.openThoughtId).toBe(thoughtOf(s)?.id)
    expect(s.openAssistantId).toBe(assistantOf(s)?.id)
    flushStreamBuf(set, get)
    expect(rendered(state(), assistantOf(state())!)).toBe('ABC')
  })
})

describe('userStream — 同流「正文先落、尾段思考后到」的落位', () => {
  /** 复刻实盘：思考 → 工具 → 回答 → 尾段思考（同一 streamStartMs）。 */
  const makeTurn = () => {
    const { set, get, state } = makeStore({
      sessionId: 's1',
      toolIndex: {},
      bgTaskIndex: {},
    })
    const dispatch = (ev: AcpEvent) => {
      flushStreamBuf(set, get)
      handleUserStreamEvent(set, get, ev)
    }
    // 工具调用收口思考与回答，并清掉两个指针（tools.ts 的真实行为）。
    const toolCall = () =>
      handleToolEvent(set, get, {
        type: 'tool_call',
        toolCall: {
          sessionUpdate: 'tool_call',
          toolCallId: 'c1',
          title: 'run_terminal_command',
          status: 'completed',
        },
      } as unknown as AcpEvent)
    /** 只留思考/回答行：工具行不参与本组顺序断言。 */
    const textRows = () =>
      state().entries.filter((e) => e.kind === 'thought' || e.kind === 'assistant')
    return { set, get, state, dispatch, toolCall, textRows }
  }

  it('尾段思考插到回答之前，不改其余顺序', () => {
    const { state, dispatch, toolCall, textRows } = makeTurn()
    dispatch(thought('先想'))
    dispatch(chunk('第一段回答'))
    toolCall()
    dispatch(chunk('最终回答'))
    dispatch(thought('尾段推理'))

    // 到达序是 [思考, 回答, 回答, 思考]；尾段思考要落到它所属的回答之前，
    // 否则同源倒序——回答在上、它的推理在下。
    const rows = textRows()
    expect(rows.map((e) => e.kind)).toEqual([
      'thought',
      'assistant',
      'thought',
      'assistant',
    ])
    const hoisted = rows[2]!
    expect(rendered(state(), hoisted)).toBe('尾段推理')
    expect(
      (hoisted as { hoistBeforeAnswerId?: string }).hoistBeforeAnswerId,
    ).toBe(rows[3]!.id)
  })

  it('回答尚未落正文时追加在末尾，不编造插入点', () => {
    const { dispatch, toolCall, textRows } = makeTurn()
    dispatch(thought('先想'))
    dispatch(chunk('第一段回答'))
    toolCall()
    dispatch(thought('尾段推理'))

    // 此刻没有正文可挂：思考只能追加，且不带搬移标记
    const rows = textRows()
    expect(rows.map((e) => e.kind)).toEqual(['thought', 'assistant', 'thought'])
    expect(
      (rows[2] as { hoistBeforeAnswerId?: string }).hoistBeforeAnswerId,
    ).toBeUndefined()
  })
})

describe('userStream — user_message 回放 / 注入', () => {
  it('user_message 带 isInterjection 时创建带 isInterjection 的 user 行', () => {
    const { set, get, state } = makeStore({ sessionId: 's1' })
    handleUserStreamEvent(set, get, {
      type: 'user_message',
      text: '插话内容',
      isInterjection: true,
      ts: 12345,
    })
    const users = state().entries.filter((e) => e.kind === 'user')
    expect(users).toHaveLength(1)
    expect(users[0]).toMatchObject({
      kind: 'user',
      text: '插话内容',
      isInterjection: true,
      ts: 12345,
    })
  })

  it('user_message 带 isShell（TUI `!` 直连 bash 回放）→ 用户行标 isShell', () => {
    const { set, get, state } = makeStore({ sessionId: 's1' })
    handleUserStreamEvent(set, get, {
      type: 'user_message',
      text: 'git status',
      isShell: true,
      ts: 12345,
    })
    const users = state().entries.filter((e) => e.kind === 'user')
    expect(users).toHaveLength(1)
    expect(users[0]).toMatchObject({ kind: 'user', text: 'git status', isShell: true })
  })

  it('普通 user_message 不带 isShell', () => {
    const { set, get, state } = makeStore({ sessionId: 's1' })
    handleUserStreamEvent(set, get, { type: 'user_message', text: '普通提问', ts: 1 })
    expect(state().entries[0]).toMatchObject({ kind: 'user', text: '普通提问' })
    expect((state().entries[0] as { isShell?: boolean }).isShell).toBeUndefined()
  })
})

/**
 * 已收口回合的输出守卫：自动唤醒轮（kill 通知 / 子代理完成注入）的触发
 * 提示是隐藏 system-reminder，按设计不清 lastCompletedTurn，只能靠流/回合
 * 身份比对放行。放行失败时 thought/chunk 整轮被丢、只剩工具行与回合标记
 * （直播看不到、重放又正常）。
 */
describe('userStream — 已收口回合守卫（自动唤醒轮直播）', () => {
  const closed = (lastCompletedTurn: Record<string, unknown>) => ({
    sessionId: 's1',
    conn: 'ready' as const,
    awaitingNext: true,
    liveStream: null,
    lastCompletedTurn,
  })

  it('同一已收口流的迟到输出仍丢弃', () => {
    const { set, get, state } = makeStore(closed({ turnStartMs: 500, streamStartMs: 1000, endMs: 2000 }))
    handleUserStreamEvent(set, get, chunk('迟到正文', 1000))
    expect(assistantOf(state())).toBeUndefined()
    expect(state().liveStream).toBeNull()
  })

  it('唤醒轮（流起点不同）放行：思考与正文都渲染，并退掉旧守卫', () => {
    const { set, get, state } = makeStore(closed({ turnStartMs: 500, streamStartMs: 1000, endMs: 2000 }))
    handleUserStreamEvent(set, get, thought('唤醒思考', 3000))
    handleUserStreamEvent(set, get, chunk('唤醒正文', 3000))
    expect(rendered(state(), thoughtOf(state())!)).toContain('唤醒思考')
    const a = assistantOf(state())
    expect(a).toBeDefined()
    expect(rendered(state(), a!)).toBe('唤醒正文')
    expect(state().lastCompletedTurn).toBeUndefined()
  })

  it('戳记只剩回合身份（streamStartMs 被重复收尾抹掉）→ 用 turnStartMs 判新回合放行', () => {
    const { set, get, state } = makeStore(closed({ turnStartMs: 500, endMs: 2000 }))
    handleUserStreamEvent(set, get, {
      type: 'thought',
      text: '唤醒思考',
      streamStartMs: 3000,
      turnStartMs: 600,
    } as AcpEvent)
    handleUserStreamEvent(set, get, {
      type: 'chunk',
      text: '唤醒正文',
      streamStartMs: 3000,
      turnStartMs: 600,
    } as AcpEvent)
    const a = assistantOf(state())
    expect(a).toBeDefined()
    expect(rendered(state(), a!)).toBe('唤醒正文')
  })

  it('身份不可比（无流也无回合戳）时保守丢弃', () => {
    const { set, get, state } = makeStore(closed({ endMs: 2000 }))
    handleUserStreamEvent(set, get, chunk('迟到正文', 3000))
    expect(assistantOf(state())).toBeUndefined()
  })
})

describe('userStream — Grok 思考耗时与取消收口', () => {
  it('Grok 思考（无 thoughtId，带 host 合成起止时间）切到回答时显示 Thought for Xs，后续无时间戳分片不丢已记录耗时', () => {
    const { set, get, state } = makeStore({ sessionId: 's1' })
    handleUserStreamEvent(set, get, {
      type: 'thought',
      text: 'step 1',
      streamStartMs: 1000,
      thoughtStartMs: 1000,
      thoughtEndMs: 2000,
    } as AcpEvent)
    handleUserStreamEvent(set, get, {
      type: 'thought',
      text: ' step 2',
      streamStartMs: 1000,
      thoughtStartMs: 1000,
      thoughtEndMs: 3400,
    } as AcpEvent)
    flushStreamBuf(set, get)
    handleUserStreamEvent(set, get, {
      type: 'thought',
      text: ' tail',
      streamStartMs: 1000,
    } as AcpEvent)
    flushStreamBuf(set, get)
    handleUserStreamEvent(set, get, chunk('Answer', 1000))
    expect(thoughtOf(state())).toMatchObject({
      streaming: false,
      elapsed: '2.4s',
      text: 'step 1 step 2 tail',
    })
  })

  it('取消回合时思考条目收口保留已记录的 elapsed', () => {
    const { set, get, state } = makeStore({
      sessionId: 's1',
      conn: 'busy',
      turnStartedAt: 1000,
      refreshSessionStats: vi.fn(),
    })
    handleUserStreamEvent(set, get, {
      type: 'thought',
      text: 'halfway',
      streamStartMs: 1000,
      thoughtStartMs: 1000,
      thoughtEndMs: 2800,
    } as AcpEvent)
    flushStreamBuf(set, get)
    handleTurnEndEvent(set, get, { type: 'cancelled', sessionId: 's1' } as AcpEvent)
    expect(thoughtOf(state())).toMatchObject({
      streaming: false,
      displayMode: 'collapsed',
      elapsed: '1.8s',
    })
  })
})
