// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { applyEntryMsgSeq, envelopeTotalTokens, reorderLateAgentEvents, replayUpdates } from './envelopeReplay'
import { historyReplayActive } from './globals'
import type { ChatState } from './types'

function env(kind: string, over: Record<string, unknown> = {}, paramsMeta?: Record<string, unknown>): Record<string, unknown> {
  const e: Record<string, unknown> = {
    method: 'session/update',
    params: { update: { sessionUpdate: kind, ...over } },
  }
  if (paramsMeta) (e.params as Record<string, unknown>)._meta = paramsMeta
  return e
}

it('uses absolute envelope coordinates for a tail page, leaving unanchored messages unbound', () => {
  const rows: ChatState['entries'] = [
    { id: 'late', kind: 'assistant', text: 'same' },
    { id: 'other', kind: 'assistant', text: 'same' },
  ]
  const page = [{ msgSeq: 707, branchEntryId: 'third' }, { msgSeq: 706, branchEntryId: 'second' }]
  const stamped = applyEntryMsgSeq(rows, new Map([['late', 707], ['other', 705]]), page)
  expect(stamped[0]).toMatchObject({ msgSeq: 707, branchEntryId: 'third' })
  expect(stamped[1]).not.toHaveProperty('branchEntryId')
})

it('按消息序号恢复每轮权限，旧消息不继承相邻回合的权限', () => {
  const rows: ChatState['entries'] = [
    { id: 'old', kind: 'user', text: 'same', msgSeq: 0 },
    { id: 'first', kind: 'user', text: 'same', msgSeq: 1 },
    { id: 'next', kind: 'user', text: 'same' },
  ]
  const updates = [
    { msgSeq: 5, ...env('user_message_chunk', {}, { permission: 'read-only' }) },
    { msgSeq: 1, ...env('user_message_chunk', {}, { permission: 'auto' }) },
  ]
  const stamped = applyEntryMsgSeq(rows, new Map([['next', 5]]), updates)
  expect(stamped.map(row => row.kind === 'user' && row.turnPermission)).toEqual([undefined, 'auto', 'read-only'])
})

describe('reorderLateAgentEvents', () => {
  it('正常顺序不变', () => {
    const updates = [env('user_message_chunk', { content: 'q' }), env('agent_message_chunk', { content: 'a' }), env('turn_completed')]
    expect(reorderLateAgentEvents(updates)).toEqual(updates)
  })

  it('收口后的迟到 chunk 插入到 terminal 之前', () => {
    const terminal = env('turn_completed', {}, { turnStartMs: 100, agentTimestampMs: 150 })
    const late = env('agent_message_chunk', {
      content: 'late',
      _meta: { turnStartMs: 100, agentTimestampMs: 149 },
    })
    const ordered = reorderLateAgentEvents([terminal, late])
    expect(ordered).toEqual([late, terminal])
  })

  it('新 user 回合后不再重排旧 chunk', () => {
    const late = env('agent_message_chunk', {
      content: 'late',
      _meta: { turnStartMs: 100, agentTimestampMs: 149 },
    })
    const terminal = env('turn_completed', {}, { agentTimestampMs: 150 })
    const nextUser = env('user_message_chunk', { content: 'next round' })
    const ordered = reorderLateAgentEvents([terminal, nextUser, late])
    expect(ordered[2]).toBe(late)
  })

  it('不属于已收口回合的迟到事件被丢弃', () => {
    const stray = env('agent_thought_chunk', {
      content: 'stray',
      _meta: { turnStartMs: 999, agentTimestampMs: 1000 },
    })
    const terminal = env('turn_completed', {}, { agentTimestampMs: 150 })
    const ordered = reorderLateAgentEvents([terminal, stray])
    expect(ordered).toEqual([terminal])
  })

  it('取消回合迟落的用户回声（agentTs 早于终态）移回 terminal 之前', () => {
    // 真实形态：echo 落盘在 turn_completed 之后，但 agentTimestampMs 仍早于终态。
    const terminal = env('turn_completed', { stop_reason: 'cancelled' }, { agentTimestampMs: 1500 })
    const echo = env('user_message_chunk', { content: 'hi' }, { agentTimestampMs: 1200 })
    expect(reorderLateAgentEvents([terminal, echo])).toEqual([echo, terminal])
  })

  it('回声插到前一条 user 之后，而非页首', () => {
    const userA = env('user_message_chunk', { content: 'q' }, { agentTimestampMs: 100 })
    const thought = env('agent_thought_chunk', { content: 't' }, { agentTimestampMs: 110 })
    const terminal = env('turn_completed', { stop_reason: 'cancelled' }, { agentTimestampMs: 1500 })
    const echo = env('user_message_chunk', { content: 'hi' }, { agentTimestampMs: 120 })
    expect(reorderLateAgentEvents([userA, thought, terminal, echo])).toEqual([
      userA,
      echo,
      thought,
      terminal,
    ])
  })

  it('晚于终态的 user 消息是下一回合的 prompt，不移动', () => {
    const terminal = env('turn_completed', { stop_reason: 'cancelled' }, { agentTimestampMs: 1500 })
    const next = env('user_message_chunk', { content: '继续' }, { agentTimestampMs: 1600 })
    expect(reorderLateAgentEvents([terminal, next])).toEqual([terminal, next])
  })

  it('无 agentTimestampMs 的 user 消息保持原位（旧日志 legacy 行为）', () => {
    const terminal = env('turn_completed', { stop_reason: 'cancelled' }, { agentTimestampMs: 1500 })
    const next = env('user_message_chunk', { content: '继续' })
    expect(reorderLateAgentEvents([terminal, next])).toEqual([terminal, next])
  })
})

describe('envelopeTotalTokens', () => {
  it('读取 params._meta.totalTokens', () => {
    expect(envelopeTotalTokens({ params: { _meta: { totalTokens: 123 } } })).toBe(123)
    expect(envelopeTotalTokens({ params: {} })).toBeUndefined()
    expect(envelopeTotalTokens({})).toBeUndefined()
  })
})

describe('replayUpdates', () => {
  it('回放事件喂给 handleEvent 并聚合 user 文本', () => {
    const handled: unknown[] = []
    const getStore = () =>
      ({
        handleEvent: (ev: unknown) => handled.push(ev),
        appendLocalEntry: () => {},
        topTasks: [],
      }) as unknown as ChatState

    const res = replayUpdates(getStore as never, [
      env('user_message_chunk', { content: '你好' }),
      env('agent_message_chunk', { content: '回复' }),
    ])
    // agent 事件处理前先 flush 缓冲 user；chunk 随后直喂
    expect(handled).toHaveLength(2)
    expect(handled[0]).toMatchObject({ type: 'user_message', text: '你好' })
    expect(handled[1]).toMatchObject({ type: 'chunk', text: '回复' })
    expect(res.turnOpen).toBe(true)
  })

  it('回放期间置位历史回放作用域，结束后（含抛错）复位', () => {
    const seen: boolean[] = []
    const getStore = () =>
      ({
        handleEvent: () => seen.push(historyReplayActive()),
        appendLocalEntry: () => {},
        topTasks: [],
      }) as unknown as ChatState
    replayUpdates(getStore as never, [
      env('agent_message_chunk', { content: 'a' }),
    ])
    expect(seen).toEqual([true])
    expect(historyReplayActive()).toBe(false)

    const throwing = () =>
      ({
        handleEvent: () => {
          throw new Error('boom')
        },
        appendLocalEntry: () => {},
        topTasks: [],
      }) as unknown as ChatState
    expect(() =>
      replayUpdates(throwing as never, [
        env('agent_message_chunk', { content: 'b' }),
      ]),
    ).toThrow('boom')
    expect(historyReplayActive()).toBe(false)
  })

  it('direct-bash 的 user chunk（块 _meta.bash_command）聚合后仍带 isShell', () => {
    const handled: unknown[] = []
    const getStore = () =>
      ({ handleEvent: (ev: unknown) => handled.push(ev), appendLocalEntry: () => {}, topTasks: [] }) as unknown as ChatState
    const res = replayUpdates(getStore as never, [
      env('user_message_chunk', {
        content: { type: 'text', text: 'ls -la', _meta: { bash_command: 'ls -la' } },
      }),
      env('agent_message_chunk', { content: 'ok' }),
    ])
    expect(handled[0]).toMatchObject({ type: 'user_message', text: 'ls -la', isShell: true })
    expect(res.turnOpen).toBe(true)
  })

  it('turn_completed 后无新 user → turnOpen false', () => {
    const handled: unknown[] = []
    const getStore = () =>
      ({ handleEvent: (ev: unknown) => handled.push(ev), appendLocalEntry: () => {}, topTasks: [] }) as unknown as ChatState
    const res = replayUpdates(getStore as never, [
      env('user_message_chunk', { content: 'q' }),
      env('turn_completed', { stop_reason: 'completed' }, { agentTimestampMs: 200 }),
    ])
    expect(res.turnOpen).toBe(false)
    // 有 user + turn_completed → handled 至少含 user_message
    expect(handled.some((h) => (h as { type?: string }).type === 'user_message')).toBe(true)
  })

  it('旧页不更新占用，最新页优先使用明确的窗口快照，压缩后失效', () => {
    const handled: unknown[] = []
    const getStore = () =>
      ({ handleEvent: (ev: unknown) => handled.push(ev), appendLocalEntry: () => {}, topTasks: [] }) as unknown as ChatState
    const usageEnv = env('usage_update', { used: 5, size: 10, cost: 1 }, { totalTokens: 77 })
    const res = replayUpdates(getStore as never, [usageEnv], { applyUsage: false })
    // 页面 usage 事件被跳过
    expect(handled.some((h) => (h as { type?: string }).type === 'usage')).toBe(false)
    void res

    const handled2: unknown[] = []
    const getStore2 = () =>
      ({ handleEvent: (ev: unknown) => handled2.push(ev), appendLocalEntry: () => {}, topTasks: [] }) as unknown as ChatState
    replayUpdates(getStore2 as never, [usageEnv])
    expect(handled2).toEqual([{ type: 'usage', used: 5, size: 10, cost: 1 }])
    const legacy = env('agent_message_chunk', { content: 'reply' }, { totalTokens: 77 })
    replayUpdates(getStore2 as never, [legacy])
    expect(handled2.at(-1)).toEqual({ type: 'usage', used: 77 })
    replayUpdates(getStore2 as never, [legacy, env('auto_compact_completed', { tokens_after: 3 })])
    expect(handled2.at(-1)).toEqual({ type: 'usage', used: null })
  })

  it('model 切换插入提示行', () => {
    const entries: unknown[] = []
    const handled: unknown[] = []
    const getStore = () =>
      ({
        handleEvent: (ev: unknown) => handled.push(ev),
        appendLocalEntry: (e: unknown) => entries.push(e),
        topTasks: [],
        models: [],
      }) as unknown as ChatState
    replayUpdates(getStore as never, [
      env('user_message_chunk', { content: 'a', _meta: { modelId: 'grok-3' } }),
      env('user_message_chunk', { content: 'b', _meta: { modelId: 'grok-4' } }),
    ])
    expect(entries.some((e) => JSON.stringify(e).includes('模型已从'))).toBe(true)
  })

  it('取消回合回声迟落（复刻真实会话形态）：user 行先于收口标记，时长从回声时间推导', () => {
    // 复刻 019fbcfe 会话：[retry_state, turn_completed(cancelled), user 'hi']
    // —— echo 落盘最晚但 agentTimestampMs 最早，replay 必须先 flush user
    // 再追加 marker，且 turnStartedAt 取回声的 agentTs（真实 prompt 时刻）。
    const handled: unknown[] = []
    const getStore = () =>
      ({ handleEvent: (ev: unknown) => handled.push(ev), appendLocalEntry: () => {}, topTasks: [] }) as unknown as ChatState
    const res = replayUpdates(getStore as never, [
      env('retry_state', { type: 'retrying', attempt: 1 }, { agentTimestampMs: 1300 }),
      env('turn_completed', { stop_reason: 'cancelled' }, { agentTimestampMs: 1500 }),
      env('user_message_chunk', { content: 'hi' }, { agentTimestampMs: 1200 }),
    ])
    // retry_state 派发 session_notification（只进状态栏，不产生条目）。
    expect(handled.map((h) => (h as { type?: string }).type)).toEqual([
      'user_message',
      'session_notification',
      'turn_completed',
    ])
    expect(handled[0]).toMatchObject({ type: 'user_message', text: 'hi' })
    expect(handled[2]).toMatchObject({ type: 'turn_completed', turnStartedAt: 1200, endMs: 1500 })
    expect(res.turnOpen).toBe(false)
  })

  it('聚合用户行的 user_message 取首条 chunk 的 msgSeq', () => {
    const handled: unknown[] = []
    const getStore = () =>
      ({ handleEvent: (ev: unknown) => handled.push(ev), appendLocalEntry: () => {}, topTasks: [] }) as unknown as ChatState
    const res = replayUpdates(getStore as never, [
      { ...env('user_message_chunk', { content: '你好' }), msgSeq: 10 },
      { ...env('user_message_chunk', { content: '，世界' }), msgSeq: 11 },
      { ...env('agent_message_chunk', { content: '回' }), msgSeq: 12 },
    ])
    expect(handled[0]).toMatchObject({ type: 'user_message', text: '你好，世界', msgSeq: 10 })
    expect(handled[1]).toMatchObject({ type: 'chunk', text: '回', msgSeq: 12 })
    expect(res.entryMsgSeq).toBeInstanceOf(Map)
  })

  it('回放产生的条目按首条事件盖信封 msgSeq（entryMsgSeq 表）', () => {
    const entries: Array<Record<string, unknown>> = []
    const getStore = () =>
      ({
        handleEvent: (ev: unknown) => {
          const t = (ev as { type?: string }).type
          // 模拟条目创建：不带 msgSeq（由 applyEntryMsgSeq 补盖）。
          if (t === 'chunk') {
            entries.push({ id: `e${entries.length}`, kind: 'assistant', text: '' })
          } else if (t === 'thought') {
            entries.push({ id: `e${entries.length}`, kind: 'thought', text: '' })
          }
        },
        appendLocalEntry: () => {},
        topTasks: [],
        entries,
      }) as unknown as ChatState
    const res = replayUpdates(getStore as never, [
      { ...env('agent_message_chunk', { content: 'x' }), msgSeq: 0 },
      { ...env('agent_thought_chunk', { content: 't' }), msgSeq: 1 },
    ])
    expect(entries).toHaveLength(2)
    expect(res.entryMsgSeq.get('e0')).toBe(0)
    expect(res.entryMsgSeq.get('e1')).toBe(1)
  })

  it('迟落回声与下一回合 prompt 混邻：两条 user 分行，中间被收口标记隔开', () => {
    const handled: unknown[] = []
    const getStore = () =>
      ({ handleEvent: (ev: unknown) => handled.push(ev), appendLocalEntry: () => {}, topTasks: [] }) as unknown as ChatState
    replayUpdates(getStore as never, [
      env('turn_completed', { stop_reason: 'cancelled' }, { agentTimestampMs: 1500 }),
      env('user_message_chunk', { content: '第一条' }, { agentTimestampMs: 1200 }),
      env('user_message_chunk', { content: '继续' }, { agentTimestampMs: 1600 }),
      env('agent_thought_chunk', { content: 't' }, { agentTimestampMs: 1700 }),
    ])
    // 第一条回声移到 terminal 前；「继续」留在 terminal 后开新回合。
    expect(handled.map((h) => (h as { type?: string }).type)).toEqual([
      'user_message',
      'turn_completed',
      'user_message',
      'thought',
    ])
    expect(handled[0]).toMatchObject({ text: '第一条' })
    expect(handled[2]).toMatchObject({ text: '继续' })
  })

  it('hostTurn 注入不画用户行，且结束当前 user run', () => {
    const handled: unknown[] = []
    const getStore = () =>
      ({ handleEvent: (ev: unknown) => handled.push(ev), appendLocalEntry: () => {}, topTasks: [] }) as unknown as ChatState
    replayUpdates(getStore as never, [
      env('user_message_chunk', { content: 'A' }),
      env('user_message_chunk', { content: 'injected', _meta: { hostTurn: true } }),
      env('user_message_chunk', { content: 'B' }),
      env('agent_message_chunk', { content: 'ok' }),
    ])
    const users = handled.filter((h) => (h as { type?: string }).type === 'user_message')
    expect(users).toEqual([
      expect.objectContaining({ text: 'A' }),
      expect.objectContaining({ text: 'B' }),
    ])
  })

  it('见过 promptIndex 之后的无标记 user run（如回合中插话）照常画用户行', () => {
    const handled: unknown[] = []
    const getStore = () =>
      ({ handleEvent: (ev: unknown) => handled.push(ev), appendLocalEntry: () => {}, topTasks: [] }) as unknown as ChatState
    replayUpdates(getStore as never, [
      env('user_message_chunk', { content: 'A', _meta: { promptIndex: 0 } }),
      env('agent_message_chunk', { content: 'a1' }),
      env('user_message_chunk', { content: 'steer prompt' }),
      env('agent_message_chunk', { content: 'p1' }),
      env('user_message_chunk', { content: 'B', _meta: { promptIndex: 1 } }),
    ])
    const users = handled.filter((h) => (h as { type?: string }).type === 'user_message')
    expect(users.map((h) => (h as { text?: string }).text)).toEqual(['A', 'steer prompt', 'B'])
  })

  it('连续到达的引导消息与原始输入分别回放', () => {
    const handled: unknown[] = []
    const getStore = () =>
      ({ handleEvent: (ev: unknown) => handled.push(ev), appendLocalEntry: () => {}, topTasks: [] }) as unknown as ChatState
    replayUpdates(getStore as never, [
      env('user_message_chunk', { content: '原始输入' }),
      env('user_message_chunk', { content: '补充一', _meta: { isInterjection: true } }),
      env('user_message_chunk', { content: '补充二', _meta: { isInterjection: true } }),
    ])
    expect(handled).toMatchObject([
      { type: 'user_message', text: '原始输入', isInterjection: undefined },
      { type: 'user_message', text: '补充一', isInterjection: true },
      { type: 'user_message', text: '补充二', isInterjection: true },
    ])
  })

  it('回放解析 interjection 包装文本并带上 isInterjection 标志', () => {
    const handled: unknown[] = []
    const getStore = () =>
      ({ handleEvent: (ev: unknown) => handled.push(ev), appendLocalEntry: () => {}, topTasks: [] }) as unknown as ChatState
    replayUpdates(getStore as never, [
      env('user_message_chunk', {
        content:
          'The user sent a message while you were working:\n<user_query>\n提交完了就部署fe\n</user_query>\nMake sure to complete any unfinished tasks from previous turns.',
      }),
    ])
    const users = handled.filter((h) => (h as { type?: string }).type === 'user_message')
    expect(users).toEqual([
      expect.objectContaining({
        text: '提交完了就部署fe',
        isInterjection: true,
      }),
    ])
  })
})

// ── 仍在跑的任务：那行 started 只属于顶部任务条 ────────────────────────
describe('replayUpdates — 在跑任务的 started 行', () => {
  const started = env('task_backgrounded', {
    task_id: 't1',
    description: '跑集成测试',
    command: 'npm run test:e2e',
  })

  it('顶栏已显示该任务（注册表命中）→ 回放不画这行', () => {
    const handled: unknown[] = []
    const getStore = () =>
      ({
        handleEvent: (ev: unknown) => handled.push(ev),
        appendLocalEntry: () => {},
        topTasks: [{ taskId: 't1', title: '跑集成测试' }],
        runningProbeTaskIds: [],
      }) as unknown as ChatState
    replayUpdates(getStore as never, [started])
    expect(handled).toHaveLength(0)
  })

  // 注册表读取可能早于 session/load 落地（顶栏还是空的）。此时探活存活集
  // 仍要挡住这条没有终态可等的悬空行——否则它先画出来、10s 后又冒一条顶栏行。
  it('探活报告该任务在跑（顶栏还没填上）→ 回放同样不画这行', () => {
    const handled: unknown[] = []
    const getStore = () =>
      ({
        handleEvent: (ev: unknown) => handled.push(ev),
        appendLocalEntry: () => {},
        topTasks: [],
        runningProbeTaskIds: ['t1'],
      }) as unknown as ChatState
    replayUpdates(getStore as never, [started])
    expect(handled).toHaveLength(0)
  })

  it('不在在跑集合里（已结束/未探到）→ 照旧作为历史行回放', () => {
    const handled: unknown[] = []
    const getStore = () =>
      ({
        handleEvent: (ev: unknown) => handled.push(ev),
        appendLocalEntry: () => {},
        topTasks: [{ taskId: 'other', title: '别的任务' }],
        runningProbeTaskIds: [],
      }) as unknown as ChatState
    replayUpdates(getStore as never, [started])
    expect(handled).toEqual([
      expect.objectContaining({ type: 'task_lifecycle', kind: 'started', taskId: 't1' }),
    ])
  })
})
