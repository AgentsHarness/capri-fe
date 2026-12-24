// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AcpEvent, ScrollEntry } from '../../api/types'
import {
  applySubagentViewEvent,
  sealSubagentStreaming,
  subagentToolItem,
  subagentViewAppend,
} from './subagentView'
import { usePins } from '../historyPins'
import { extractToolDetail } from '../../scrollback/toolDetail'

type ThoughtEvent = Extract<AcpEvent, { type: 'thought' }>

const thought = (over: Partial<ThoughtEvent> = {}): AcpEvent => ({
  type: 'thought',
  text: 'hmm',
  ...over,
})

/** 取视图末条（断言收口标记用），并校验条目种类。 */
function lastOf(items: ScrollEntry[]): ScrollEntry {
  const e = items[items.length - 1]
  if (!e) throw new Error('expected an entry')
  return e
}

describe('subagentViewAppend — thought 耗时', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
  })
  afterEach(() => vi.useRealTimers())

  it('回放只显示该段的起止时间差', () => {
    const items = subagentViewAppend([], thought({
      streamStartMs: 1_797_527_252_968,
      thoughtStartMs: 1_797_531_686_621,
      thoughtEndMs: 1_797_531_686_623,
    }))
    expect(sealSubagentStreaming(items)[0]).toMatchObject({ streaming: false, elapsed: '2ms' })
  })

  it('缺少有效起止时间时忽略旧 host 的累计 elapsedMs 和本地计时', () => {
    const items = subagentViewAppend([], { ...thought(), elapsedMs: 4_433_653 } as AcpEvent)
    vi.advanceTimersByTime(1500)
    expect(sealSubagentStreaming(items)[0]).toMatchObject({ streaming: false, elapsed: undefined })
  })

  it('相邻思考分段，迟到的结束事件只更新匹配的条目', () => {
    let items = subagentViewAppend([], thought({ thoughtId: 'a' }))
    items = subagentViewAppend(items, thought({ thoughtId: 'b', text: 'next' }))
    items = subagentViewAppend(items, thought({
      thoughtId: 'a', text: '', thoughtStartMs: 500, thoughtEndMs: 2800,
    }))
    expect(items).toMatchObject([
      { text: 'hmm', streaming: false, elapsed: '2.3s' },
      { text: 'next', streaming: true },
    ])
  })

  it('迟到的结束正文只追加到同流的已完成思考，不打断下一条思考', () => {
    const first = { thoughtId: 'a', streamStartMs: 1000, thoughtStartMs: 1100 }
    let items = subagentViewAppend([], thought({ ...first, text: '甲' }))
    items = subagentViewAppend(items, thought({ ...first, text: '', thoughtEndMs: 2400 }))
    items = subagentViewAppend(items, thought({ thoughtId: 'b', text: '下一段' }))
    items = subagentViewAppend(items, thought({ ...first, text: '乙', thoughtEndMs: 2400 }))
    expect(items).toMatchObject([
      { text: '甲乙', streaming: false, elapsed: '1.3s' },
      { text: '下一段', streaming: true },
    ])
    items = subagentViewAppend(items, thought({
      thoughtId: 'a', streamStartMs: 5000, thoughtStartMs: 5100, thoughtEndMs: 6800, text: '新流',
    }))
    expect(items.map(e => e.kind === 'thought' && e.text)).toEqual(['甲乙', '下一段', '新流'])
  })

  it('Grok 子代理思考（无 thoughtId，带 host 合成起止时间）按流分段且保留耗时', () => {
    let items = subagentViewAppend([], thought({
      text: 'first', streamStartMs: 1000, thoughtStartMs: 1000, thoughtEndMs: 3500,
    }))
    items = subagentViewAppend(items, thought({
      text: 'second', streamStartMs: 9000, thoughtStartMs: 9000, thoughtEndMs: 10200,
    }))
    const sealed = sealSubagentStreaming(items)
    expect(sealed).toMatchObject([
      { text: 'first', streaming: false, elapsed: '2.5s' },
      { text: 'second', streaming: false, elapsed: '1.2s' },
    ])
  })
})

it('子代理插话未直播时仍按原生生成时间分开前后两段回复', () => {
  let items = subagentViewAppend([], { type: 'chunk', text: '第', streamStartMs: 100 })
  items = subagentViewAppend(items, { type: 'chunk', text: '一段', streamStartMs: 100 })
  items = subagentViewAppend(items, { type: 'chunk', text: '第二段', streamStartMs: 300 })
  expect(items).toMatchObject([
    { kind: 'assistant', text: '第一段', streaming: false },
    { kind: 'assistant', text: '第二段', streaming: true },
  ])
})

describe('subagentViewToolItem — todo/plan update 顶层赝品 kind:"think"', () => {
  it('真实 wire 序列：tool_call(todo_write) + update(kind:think, _meta plan) → 动词不落 "Thought"', () => {
    // 用户实测（子代理 01a053ba…）：
    // tool_call  title=todo_write、顶层无 kind、_meta.x.ai/tool.kind=plan；
    // tool_call_update title="Updating plan"、顶层 kind="think"、_meta 恒 plan。
    let items = subagentViewAppend([], {
      type: 'tool_call',
      toolCall: {
        toolCallId: 'call_92b252d6d5444608b4834ff4',
        title: 'todo_write',
        rawInput: { todos: [{ content: 'x', id: '1', status: 'pending' }] },
        _meta: {
          'x.ai/tool': { kind: 'plan', label: 'Plan', name: 'todo_write' },
        },
      },
    } as AcpEvent)
    items = subagentViewAppend(items, {
      type: 'tool_call_update',
      toolCallUpdate: {
        toolCallId: 'call_92b252d6d5444608b4834ff4',
        kind: 'think',
        title: 'Updating plan',
        rawInput: { merge: true, variant: 'TodoWrite' },
        _meta: {
          'x.ai/tool': { kind: 'plan', label: 'Plan', name: 'todo_write' },
        },
      },
    } as AcpEvent)
    const entry = items[items.length - 1]
    if (entry.kind !== 'tool') throw new Error('expected tool')
    // 分类取 _meta 权威值 plan（不取顶层赝品 think）→ 动词是默认 Ran/Running，
    // 标题是真实工具名 "Updating plan"，不以 Thought 开头。
    expect(entry.kindName).toBe('plan')
    expect(entry.verb.startsWith('Thought')).toBe(false)
    expect(entry.verb.startsWith('Thinking')).toBe(false)
    expect(entry.title).toBe('Updating plan')
  })
})

describe('subagentViewAppend — 回合收口标记（TUI session_event.rs 对齐）', () => {
  it('turn_completed 成功 + elapsedMs → "Worked for X"（无句号）', () => {
    const items = subagentViewAppend([], {
      type: 'turn_completed',
      elapsedMs: 125000,
    } as AcpEvent)
    const e = lastOf(items)
    expect(e.kind).toBe('session_event')
    expect(e.kind === 'session_event' && e.text).toBe('Worked for 2m5s')
    expect(e.kind === 'session_event' && e.warning).toBeUndefined()
  })

  it('turn_completed error + agentResult + elapsedMs → "Turn failed in X: err" 带 warning', () => {
    const items = subagentViewAppend([], {
      type: 'turn_completed',
      stopReason: 'error',
      agentResult: 'connection reset',
      elapsedMs: 3000,
    } as AcpEvent)
    const e = lastOf(items)
    expect(e.kind).toBe('session_event')
    expect(e.kind === 'session_event' && e.text).toBe(
      'Turn failed in 3.0s: connection reset',
    )
    expect(e.kind === 'session_event' && e.warning).toBe(true)
  })

  it('turn_completed rate_limit → "Turn failed in X: rate limited"', () => {
    const items = subagentViewAppend([], {
      type: 'turn_completed',
      stopReason: 'rate_limit',
      elapsedMs: 32000,
    } as AcpEvent)
    const e = lastOf(items)
    expect(e.kind === 'session_event' && e.text).toBe(
      'Turn failed in 32s: rate limited',
    )
  })

  it('turn_completed cancelled + elapsedMs → "Turn cancelled by user in X."', () => {
    const items = subagentViewAppend([], {
      type: 'turn_completed',
      stopReason: 'cancelled',
      elapsedMs: 10000,
    } as AcpEvent)
    const e = lastOf(items)
    expect(e.kind === 'session_event' && e.text).toBe(
      'Turn cancelled by user in 10s.',
    )
  })

  it('update 原样字段（live rail 形状）→ stop_reason/agent_result/elapsed_ms 兜底', () => {
    const items = subagentViewAppend([], {
      type: 'turn_completed',
      update: { stop_reason: 'error', agent_result: 'boom', elapsed_ms: 2500 },
    } as unknown as AcpEvent)
    const e = lastOf(items)
    expect(e.kind === 'session_event' && e.text).toBe('Turn failed in 2.5s: boom')
  })

  it('turn_completed 无任何数据 → 回退旧固定文案 "— turn ended —"', () => {
    const items = subagentViewAppend([], { type: 'turn_completed' } as AcpEvent)
    const e = lastOf(items)
    expect(e.kind === 'session_event' && e.text).toBe('— turn ended —')
  })

  it('live done 无数据 → 固定文案 "— turn completed —"；带 stopReason=error → Turn failed', () => {
    const idle = lastOf(subagentViewAppend([], { type: 'done' } as AcpEvent))
    expect(idle.kind === 'session_event' && idle.text).toBe('— turn completed —')

    const failed = lastOf(
      subagentViewAppend([], { type: 'done', stopReason: 'error' } as AcpEvent),
    )
    expect(failed.kind === 'session_event' && failed.text).toBe(
      'Turn failed: unknown error',
    )
  })

  it('live cancelled 无字段 → "Turn cancelled."（事件类型即 stopReason，TUI TurnCancelled）', () => {
    const items = subagentViewAppend([], { type: 'cancelled' } as AcpEvent)
    const e = lastOf(items)
    expect(e.kind === 'session_event' && e.text).toBe('Turn cancelled.')
  })

  it('turn_completed 旧日志无 elapsed_ms → turnStartedAt/endMs 推导时长', () => {
    const items = subagentViewAppend([], {
      type: 'turn_completed',
      turnStartedAt: 1000,
      endMs: 61000,
    } as AcpEvent)
    const e = lastOf(items)
    expect(e.kind === 'session_event' && e.text).toBe('Worked for 1m0s')
  })
})

describe('applySubagentViewEvent — cancelled 本地回合锚（live cancelled 无字段也带时长）', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
  })
  afterEach(() => vi.useRealTimers())

  function makeSet(state: { subagentViews: Record<string, { items: ScrollEntry[]; fetchState: string }> }) {
    return vi.fn((partial: unknown) => {
      const patch =
        typeof partial === 'function'
          ? (partial as (s: typeof state) => Partial<typeof state>)(state)
          : (partial as Partial<typeof state>)
      Object.assign(state, patch)
    }) as unknown as Parameters<typeof applySubagentViewEvent>[0]
  }

  it('直播缺少插话时标记结束后按需补齐，不在同一段生成的切片间刷新', () => {
    const state = { subagentViews: { child1: { items: [] as ScrollEntry[], fetchState: 'loaded' } } }
    const set = makeSet(state)
    const chunk = (streamStartMs: number) => applySubagentViewEvent(set, 'child1', {
      type: 'chunk', text: 'reply', streamStartMs,
    })
    chunk(100)
    chunk(100)
    expect(state.subagentViews.child1).not.toHaveProperty('refreshOnFinish')
    chunk(110)
    expect(state.subagentViews.child1).toMatchObject({ refreshOnFinish: true })
  })

  it('user_message 锚定 → cancelled 注入本地时长 "Turn cancelled by user in 1.5s."', () => {
    const state = {
      subagentViews: { child1: { items: [] as ScrollEntry[], fetchState: 'idle' } },
    }
    applySubagentViewEvent(makeSet(state), 'child1', {
      type: 'user_message',
      text: 'go',
    } as AcpEvent)
    vi.setSystemTime(new Date('2026-01-01T00:00:01.500Z'))
    applySubagentViewEvent(makeSet(state), 'child1', { type: 'cancelled' } as AcpEvent)
    const items = state.subagentViews['child1']!.items
    const e = lastOf(items)
    expect(e.kind === 'session_event' && e.text).toBe(
      'Turn cancelled by user in 1.5s.',
    )
  })

  it('锚随终态消费：下一回合 user_message 重新锚定，时长不跨回合累计', () => {
    const state = {
      subagentViews: { child1: { items: [] as ScrollEntry[], fetchState: 'idle' } },
    }
    applySubagentViewEvent(makeSet(state), 'child1', {
      type: 'user_message',
      text: 'go',
    } as AcpEvent)
    vi.setSystemTime(new Date('2026-01-01T00:00:01.500Z'))
    applySubagentViewEvent(makeSet(state), 'child1', { type: 'cancelled' } as AcpEvent)
    // 第二回合 3s 后开始、3.5s 后收到 done——时长按第二回合的锚算。
    vi.setSystemTime(new Date('2026-01-01T00:00:03.000Z'))
    applySubagentViewEvent(makeSet(state), 'child1', {
      type: 'user_message',
      text: 'again',
    } as AcpEvent)
    vi.setSystemTime(new Date('2026-01-01T00:00:03.500Z'))
    applySubagentViewEvent(makeSet(state), 'child1', { type: 'done' } as AcpEvent)
    const items = state.subagentViews['child1']!.items
    const e = lastOf(items)
    expect(e.kind === 'session_event' && e.text).toBe('Worked for 0.5s')
  })

  it('无锚（回放路径直接调 subagentViewAppend）→ done/cancelled 走固定文案回退', () => {
    const state = {
      subagentViews: { child1: { items: [] as ScrollEntry[], fetchState: 'idle' } },
    }
    applySubagentViewEvent(makeSet(state), 'child1', { type: 'done' } as AcpEvent)
    const e = lastOf(state.subagentViews['child1']!.items)
    expect(e.kind === 'session_event' && e.text).toBe('— turn completed —')
  })
})

const READ_PATH = '/repo/src/components/scrollback/kinds/TaskEntries.tsx'

/** 宿主 bridge 的 live 形状（toolCall/toolCallUpdate = session/update 的
 *  update 原样），空 toolCallId 场景与 qwen 网关实测一致。 */
const anonCall = (update: Record<string, unknown>): AcpEvent => ({
  type: update.sessionUpdate === 'tool_call' ? 'tool_call' : 'tool_call_update',
  ...(update.sessionUpdate === 'tool_call'
    ? { toolCall: update }
    : { toolCallUpdate: update }),
}) as AcpEvent

/** read 三件套：调用 / 元数据 / 终态。 */
const subagentReadTriple = (): AcpEvent[] => [
  anonCall({
    sessionUpdate: 'tool_call',
    toolCallId: 'call_sub_1',
    title: 'read_file',
    rawInput: { limit: 30, offset: 7, target_file: READ_PATH },
    _meta: { 'x.ai/tool': { kind: 'read', label: 'Read', name: 'read_file' } },
  }),
  anonCall({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'call_sub_1',
    kind: 'read',
    title: `Read \`${READ_PATH}\``,
    rawInput: { limit: 30, offset: 7, target_file: READ_PATH, variant: 'ReadFile' },
    _meta: { 'x.ai/tool': { kind: 'read', label: 'Read', name: 'read_file' } },
  }),
  anonCall({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'call_sub_1',
    status: 'completed',
    title: '',
    content: [{ type: 'content', content: { type: 'text', text: '7→export function SubagentEntry({\n' } }],
    rawOutput: {
      FileContent: { absolute_path: READ_PATH, content: '7→export function SubagentEntry({\n' },
    },
  }),
]

const toolsOf = (items: ScrollEntry[]) =>
  items.filter((e): e is Extract<ScrollEntry, { kind: 'tool' }> => e.kind === 'tool')

describe('subagentViewAppend — 工具行更新与状态合并', () => {
  it('子代理的终态只有部分参数时仍可查看命令和调用说明', () => {
    const calls = subagentViewAppend([], anonCall({
      sessionUpdate: 'tool_call', toolCallId: 'cmd', kind: 'execute',
      rawInput: { command: 'ls', description: 'Inspect files' },
    }))
    const [entry] = toolsOf(subagentViewAppend(calls, anonCall({
      sessionUpdate: 'tool_call_update', toolCallId: 'cmd', status: 'completed', rawInput: { variant: 'Bash' },
    })))
    expect(extractToolDetail(entry.raw!, entry.kindName)).toMatchObject({ command: 'ls', description: 'Inspect files' })
  })

  it('read 三件套并成一格：状态收口、内容落行、标题保留路径', () => {
    let items: ScrollEntry[] = []
    for (const ev of subagentReadTriple()) items = subagentViewAppend(items, ev)

    const tools = toolsOf(items)
    expect(tools.length).toBe(1)
    const detail = extractToolDetail(tools[0]!.raw!, tools[0]!.kindName)
    expect(tools[0]!.status).toBe('completed')
    expect(tools[0]!.title).toBe(`Read \`${READ_PATH}\``)
    expect((detail as { content?: string }).content).toContain('SubagentEntry')
  })
})
describe('subagentToolItem — 密度默认与 finishedAt', () => {
  const call = (over: Record<string, unknown> = {}) => ({
    toolCallId: 'c1',
    title: 'Run ls',
    kind: 'execute',
    status: 'in_progress',
    rawInput: { command: 'ls' },
    ...over,
  })

  beforeEach(() => {
    usePins.getState().setFePrefs({ toolDensityRank: 4 })
  })

  afterEach(() => {
    usePins.getState().setFePrefs({ toolDensityRank: 4 })
  })

  it('detailed：编辑/命令展开，探查类保持折叠', () => {
    usePins.getState().setFePrefs({ toolDensityRank: 0 })
    const running = subagentToolItem(call() as never)
    expect(running).toMatchObject({
      expanded: true,
      displayMode: 'truncated',
    })
    const read = subagentToolItem(
      call({ kind: 'read', title: 'Read a.py' }) as never,
    )
    expect(read).toMatchObject({
      expanded: false,
      displayMode: 'collapsed',
    })
    const done = subagentToolItem(
      call({ status: 'completed' }) as never,
      running,
      { live: true },
    )
    expect(done).toMatchObject({
      expanded: true,
      displayMode: 'truncated',
    })
    expect(typeof done.finishedAt).toBe('number')
  })

  it('compact：默认折叠；直播运行转完成时写入 finishedAt', () => {
    const running = subagentToolItem(call() as never)
    expect(running).toMatchObject({
      expanded: false,
      displayMode: 'collapsed',
    })
    expect(running.finishedAt).toBeUndefined()
    const done = subagentToolItem(
      call({ status: 'completed' }) as never,
      running,
      { live: true },
    )
    expect(done).toMatchObject({
      expanded: false,
      displayMode: 'collapsed',
    })
    expect(typeof done.finishedAt).toBe('number')
  })

  it('回放/历史填充不写 finishedAt：完成块不进入新块预览窗口', () => {
    const running = subagentToolItem(call() as never)
    const done = subagentToolItem(
      call({ status: 'completed' }) as never,
      running,
    )
    expect(done).toMatchObject({ status: 'completed', displayMode: 'collapsed' })
    expect(done.finishedAt).toBeUndefined()
  })
})
