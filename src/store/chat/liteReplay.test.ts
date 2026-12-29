import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AcpEvent, ScrollEntry, SessionHistoryPage, ToolCall } from '../../api/types'
import { transport } from '../../api/client'
import { usePins } from '../historyPins'
import { useChatStore } from '../chat'
import { runtime, clearContinueSessionTimer } from './globals'
import {
  applyToolBodies,
  collectLiteTurnJobs,
  extractThoughtRuns,
  extractToolBodies,
  fillAllLiteTurns,
  liteFillSummary,
  resetToolFillCache,
  thoughtEntryNeedsFill,
  toolEntryLiteOmitted,
  toolEntryLitePending,
  toolEntryNeedsFill,
} from './historyFill'
import { replayEnvelopeKeys, replayEventKeys } from './envelopeParse'
import {
  detailIsEmpty,
  extractToolDetail,
  liteOmittedBytes,
  toolBodyOmitted,
  toolBodyStillOwed,
} from '../../scrollback/toolDetail'
import { toolHeaderExtra } from '../../scrollback/toolHeaderExtra'
import { entryFoldable, toolHasExpandableBody } from '../../scrollback/entryState'
import { planDocFromEntries } from '../../scrollback/planDoc'

vi.mock('../../api/client', () => ({
  transport: {
    loadSessionHistory: vi.fn(),
    goalStatus: vi.fn().mockResolvedValue({ goal: null }),
    queueStatus: vi.fn().mockResolvedValue({ queue: [] }),
    sessionResume: vi.fn(),
    loadSession: vi.fn(),
    sessionStats: vi.fn(),
    gitInfo: vi.fn(),
    status: vi.fn(),
    rewindExecute: vi.fn(),
    rewindPoints: vi.fn(),
    onEvent: vi.fn(() => () => {}),
    getConnectionMode: vi.fn(() => 'hub'),
    isLocalDirect: vi.fn(() => false),
    // setFePrefs 会防抖回写 hub —— 给全 prefs 三件套，免得模块级 push 抛错。
    prefsOrigin: vi.fn(() => ''),
    getPrefs: vi.fn(async () => ({ prefs: {} })),
    putPrefs: vi.fn(async () => ({})),
    connect: vi.fn(),
    disconnect: vi.fn(),
  },
}))

/**
 * 精简回放（lite）FE 侧契约测试：`detail` 请求档位与 host 能力回显（含旧
 * host 降级）、条目的 lite 坐标（msgSeqEnd / liteOmitted）、只填工具正文的
 * 补全（幂等、行数与文本零变化、切会话作废、预算闸门、就地重试），以及
 * P4 的 session/load noReplay 回退分支。
 */
const SID = 's-lite'
const CWD = '/w'
const T0 = 1_700_000_000_000
const COARSE = Math.floor(T0 / 1000)

function env(msgSeq: number, update: Record<string, unknown>): unknown {
  return {
    msgSeq,
    timestamp: COARSE,
    method: 'session/update',
    params: {
      sessionId: SID,
      update: {
        ...update,
        _meta: { ...((update._meta as object) ?? {}), agentTimestampMs: T0 + msgSeq },
      },
      _meta: { agentTimestampMs: T0 + msgSeq, turnStartMs: T0 },
    },
  }
}

/**
 * host lite 投影过的工具信封：`content` 数组换成 `{type, omitted}`，
 * `rawOutput.output` 换成 `{omitted}`，标记打在 `update._meta.lite`。
 */
function liteToolEnvelopes(): unknown[] {
  return [
    env(1, {
      sessionUpdate: 'tool_call',
      toolCallId: 'c1',
      kind: 'execute',
      status: 'in_progress',
      title: 'ls -al',
      rawInput: { command: 'ls -al' },
      content: [{ type: 'content', omitted: 900 }],
      _meta: {
        'x.ai/tool': { name: 'execute', kind: 'execute', label: 'Bash' },
        lite: { omitted: 900, fields: ['content'] },
      },
    }),
    env(2, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c1',
      status: 'completed',
      rawOutput: { Bash: { output: { omitted: 300 }, exit_code: 0, truncated: false } },
      _meta: { lite: { omitted: 300, fields: ['rawOutput.output'] } },
    }),
  ]
}

/** 同两条信封的全量形态（host 没裁 = 今天的样子）。 */
function fullToolEnvelopes(): unknown[] {
  return [
    env(1, {
      sessionUpdate: 'tool_call',
      toolCallId: 'c1',
      kind: 'execute',
      status: 'in_progress',
      title: 'ls -al',
      rawInput: { command: 'ls -al' },
      content: [{ type: 'content', content: { type: 'text', text: '$ ls -al' } }],
      _meta: { 'x.ai/tool': { name: 'execute', kind: 'execute', label: 'Bash' } },
    }),
    env(2, {
      sessionUpdate: 'tool_call_update',
      toolCallId: 'c1',
      status: 'completed',
      rawOutput: {
        Bash: { output: 'total 8\ndrwxr-x .\ndrwxr-x ..', exit_code: 0, truncated: false },
      },
    }),
  ]
}

function litePage(over: Partial<SessionHistoryPage> = {}): SessionHistoryPage {
  return {
    updates: [
      env(0, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '跑一下' } }),
      ...liteToolEnvelopes(),
      env(3, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '完成' } }),
      env(4, { sessionUpdate: 'turn_completed', stop_reason: 'end_turn' }),
    ],
    promptStarts: [0],
    totalCount: 5,
    hasMore: false,
    projected: 'lite',
    ...over,
  }
}

function fullPage(over: Partial<SessionHistoryPage> = {}): SessionHistoryPage {
  return {
    updates: [
      env(0, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '跑一下' } }),
      ...fullToolEnvelopes(),
      env(3, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '完成' } }),
      env(4, { sessionUpdate: 'turn_completed', stop_reason: 'end_turn' }),
    ],
    promptStarts: [0],
    totalCount: 5,
    hasMore: false,
    ...over,
  }
}

const toolEntry = (): Extract<ScrollEntry, { kind: 'tool' }> | undefined =>
  useChatStore
    .getState()
    .entries.find((e) => e.kind === 'tool') as
    | Extract<ScrollEntry, { kind: 'tool' }>
    | undefined

const fullCalls = () =>
  vi
    .mocked(transport.loadSessionHistory)
    .mock.calls.filter((c) => (c[2] as { detail?: string } | undefined)?.detail === 'full')

beforeEach(() => {
  vi.clearAllMocks()
  usePins.setState(usePins.getInitialState())
  vi.mocked(transport.getConnectionMode).mockReturnValue('hub')
  vi.mocked(transport.isLocalDirect).mockReturnValue(false)
  // 去重集合按「这一批条目」为作用域；代际推进让上个用例的在途请求作废。
  runtime.sessionSwitchGen += 1
  resetToolFillCache()
  // host 能力档案是模块级的：不清掉的话，降级用例会把这个 host 的 lite
  // 一直停用，后面的用例就再也看不到 detail=lite 请求。
  useChatStore.setState({
    sessionId: SID,
    cwd: CWD,
    hostId: 'h1',
    selectedHostId: undefined,
    entries: [],
    pending: [],
    historyLoading: false,
    historyLoadingMore: false,
    subagentViews: {},
  })
})

afterEach(() => {
  useChatStore.getState().stopTopTaskPolling()
  useChatStore.setState({ entries: [], sessionId: undefined, cwd: undefined })
})

it('agy 未答问题的全量窗口只有提问参数，补全后可查看选项', async () => {
  const args = { questions: [{ question: '模块', options: ['甲', '乙'], is_multi_select: true }] }
  const call = {
    sessionUpdate: 'tool_call', toolFormat: 'question.draft.v1', kind: 'other', name: 'ask_question',
    title: 'Run ask_question', status: 'completed', toolCallId: 'q', args,
  }
  vi.mocked(transport.loadSessionHistory).mockResolvedValueOnce(litePage({ updates: [
    env(0, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '继续' } }),
    env(1, { ...call, _meta: { lite: { omitted: 1340 } } }),
    env(2, { sessionUpdate: 'turn_completed', stop_reason: 'end_turn' }),
  ] })).mockResolvedValueOnce(fullPage({ updates: [env(1, { ...call, rawInput: args })] }))
  await useChatStore.getState().loadHistory(SID, CWD)
  await useChatStore.getState().fillToolEntryDetail(toolEntry()!.id)
  expect(toolEntry()?.liteState).toBe('filled')
  expect(extractToolDetail(toolEntry()!.raw!, 'other')).toMatchObject({
    qaPairs: [{ question: '模块', multiSelect: true, options: [{ label: '甲' }, { label: '乙' }] }],
  })
})

it('agy 精简回放从 args.steps 恢复最新待办，翻旧页不倒退、不补拉工具输出', async () => {
  const page = (start: number, status: string) => litePage({
    promptStarts: [0, 3], totalCount: 6, hasMore: start > 0,
    updates: [
      env(start, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '检查' } }),
      env(start + 1, {
        sessionUpdate: 'tool_call', toolFormat: 'plan.steps.v1', kind: 'other', name: 'update_steps',
        toolCallId: 'steps-' + start, title: 'Run update_steps', status: 'completed',
        args: { steps: [{ title: '构建', status }] }, _meta: { lite: { omitted: 339 } },
      }),
      env(start + 2, { sessionUpdate: 'turn_completed', stop_reason: 'end_turn' }),
    ],
  })
  const load = vi.mocked(transport.loadSessionHistory)
    .mockResolvedValueOnce(page(3, 'done'))
    .mockResolvedValueOnce(page(0, 'pending'))
  await useChatStore.getState().loadHistory(SID, CWD)
  expect(useChatStore.getState().todos).toMatchObject([{ content: '构建', status: 'completed' }])
  await useChatStore.getState().loadMoreHistory()
  expect(load).toHaveBeenCalledWith(SID, CWD, { offset: 0, limit: 3, detail: 'lite' })
  expect(useChatStore.getState().todoCounts?.completed).toBe(1)
  expect(toolEntry()).toBeUndefined()
  expect(fullCalls()).toHaveLength(0)
})

describe('detail 请求档位与 host 能力回显', () => {
  it.each([
    ['local', false],
    ['hub', true],
    ['hub', false],
  ] as const)('%s 模式（本机近路 %s）默认精简回放，显式关闭后使用全文', async (mode, direct) => {
    vi.mocked(transport.getConnectionMode).mockReturnValue(mode)
    vi.mocked(transport.isLocalDirect).mockReturnValue(direct)
    const load = vi.mocked(transport.loadSessionHistory).mockResolvedValueOnce(litePage())
    await useChatStore.getState().loadHistory(SID, CWD)
    expect(load).toHaveBeenLastCalledWith(SID, CWD, { turnIndex: 1, detail: 'lite' })
    expect(toolEntryNeedsFill(toolEntry()!)).toBe(true)

    usePins.getState().setFePrefs({ liteReplay: false })
    load.mockResolvedValueOnce(fullPage())
    await useChatStore.getState().loadHistory(SID, CWD)
    expect(load).toHaveBeenLastCalledWith(SID, CWD, { turnIndex: 1 })
    expect(toolEntryNeedsFill(toolEntry()!)).toBe(false)
  })

  it('开关开：首页带 detail=lite；条目记 msgSeqEnd / liteOmitted 坐标', async () => {
    usePins.getState().setFePrefs({ liteReplay: true })
    const load = vi.mocked(transport.loadSessionHistory).mockResolvedValue(litePage())

    await useChatStore.getState().loadHistory(SID, CWD)

    expect(load).toHaveBeenCalledWith(SID, CWD, { turnIndex: 1, detail: 'lite' })
    const e = toolEntry()
    expect(e?.msgSeq).toBe(1)
    // 最后一条碰到该行的信封 = tool_call_update 的 2（补全区间右端）。
    expect(e?.msgSeqEnd).toBe(2)
    expect(e?.liteOmitted).toBe(1200)
    expect(e?.liteState).toBeUndefined()
    expect(toolEntryNeedsFill(e!)).toBe(true)
    expect(toolEntryLitePending(e!)).toBe(true)
  })

  it('全量透传页按 full 渲染，不影响后续请求的 lite 偏好', async () => {
    usePins.getState().setFePrefs({ liteReplay: true })
    const load = vi.mocked(transport.loadSessionHistory).mockResolvedValue(fullPage())

    await useChatStore.getState().loadHistory(SID, CWD)
    expect(load).toHaveBeenLastCalledWith(SID, CWD, { turnIndex: 1, detail: 'lite' })
    const e = toolEntry()
    expect(e?.liteOmitted).toBeUndefined()
    expect(e?.liteState).toBeUndefined()
    expect(toolEntryLitePending(e!)).toBe(false)
    // 正文本来就是全量 → 直接可读。
    expect((e?.raw?.rawOutput as { Bash: { output: string } }).Bash.output).toContain('total 8')

    await useChatStore.getState().loadHistory(SID, CWD)
    expect(load).toHaveBeenLastCalledWith(SID, CWD, { turnIndex: 1, detail: 'lite' })
  })

  it('开关关：首页与翻页请求逐字节同今天（连 detail 键都不带）', async () => {
    usePins.getState().setFePrefs({ liteReplay: false })
    const load = vi.mocked(transport.loadSessionHistory).mockResolvedValue(fullPage())

    await useChatStore.getState().loadHistory(SID, CWD)
    expect(load).toHaveBeenLastCalledWith(SID, CWD, { turnIndex: 1 })
    expect(
      useChatStore.getState().entries.every((e) => e.kind !== 'tool' || e.liteOmitted === undefined),
    ).toBe(true)

    // 上滑翻页：按轮次窗口 [promptStarts[0], min(promptStarts[1], loadedStart))。
    useChatStore.setState({
      historySessionId: SID,
      historyCwd: CWD,
      historyHasMore: true,
      historyLoadedStart: 3,
      historyTotalCount: 3,
      historyLoadedCount: 1,
      historyTurnIdx: 1,
      historyPromptStarts: [0, 3],
    })
    await useChatStore.getState().loadMoreHistory()
    expect(load).toHaveBeenLastCalledWith(SID, CWD, { offset: 0, limit: 3 })
    expect(fullCalls()).toHaveLength(0)
  })
})

describe('只填工具正文的补全', () => {
  beforeEach(() => {
    usePins.getState().setFePrefs({ liteReplay: true })
  })

  it('幂等：填两次结果一致；行数 / 顺序 / 非工具条目逐字段零变化', async () => {
    const load = vi
      .mocked(transport.loadSessionHistory)
      .mockResolvedValueOnce(litePage())
      .mockResolvedValue(fullPage())
    await useChatStore.getState().loadHistory(SID, CWD)
    const before = useChatStore.getState().entries
    // 深拷贝快照：非工具条目必须逐字段不变（引用相等不算证据）。
    const nonToolBefore = JSON.parse(JSON.stringify(before.filter((e) => e.kind !== 'tool')))
    const e0 = toolEntry()!
    expect(e0.liteOmitted).toBe(1200)
    // 首页请求档位（开关开 + host 支持）。
    expect(load).toHaveBeenCalledWith(SID, CWD, { turnIndex: 1, detail: 'lite' })

    await useChatStore.getState().fillToolEntryDetail(e0.id)

    // 区间精确到该条目的 [msgSeq, msgSeqEnd]，档位显式 full。
    expect(load).toHaveBeenLastCalledWith(SID, CWD, { offset: 1, limit: 2, detail: 'full' })
    const after = useChatStore.getState().entries
    expect(after.map((e) => e.id)).toEqual(before.map((e) => e.id))
    expect(after.map((e) => e.kind)).toEqual(before.map((e) => e.kind))
    expect(JSON.parse(JSON.stringify(after.filter((e) => e.kind !== 'tool')))).toEqual(
      nonToolBefore,
    )
    const e1 = after.find((e) => e.id === e0.id) as Extract<ScrollEntry, { kind: 'tool' }>
    expect((e1.raw?.rawOutput as { Bash: { output: string } }).Bash.output).toContain('total 8')
    expect((e1.raw?.content as unknown[])).toEqual([
      { type: 'content', content: { type: 'text', text: '$ ls -al' } },
    ])
    expect(e1.status).toBe(e0.status)
    expect(e1.title).toBe(e0.title)
    expect(e1.msgSeqEnd).toBe(2)
    expect(e1.liteState).toBe('filled')
    expect(toolEntryLitePending(e1)).toBe(false)

    // 再补一次：不发请求、条目一字不变。
    const calls = load.mock.calls.length
    await useChatStore.getState().fillToolEntryDetail(e0.id)
    expect(load.mock.calls.length).toBe(calls)
    expect(useChatStore.getState().entries).toBe(after)
  })

  it('旧版 Codex 的纯字符串输出在精简工具卡展开时原样恢复', async () => {
    const tool = { sessionUpdate: 'tool_call', toolCallId: 'c1', kind: 'execute', title: 'printf sample' }
    const rawOutput = 'first line\n  indented line\n'
    vi.mocked(transport.loadSessionHistory)
      .mockResolvedValueOnce(litePage({ updates: [env(1, { ...tool, status: 'completed', _meta: { lite: { omitted: 30, msgSeqEnd: 2 } } })] }))
      .mockResolvedValueOnce(fullPage({ updates: [env(1, tool), env(2, { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed', rawOutput })] }))
    await useChatStore.getState().loadHistory(SID, CWD)
    await useChatStore.getState().fillToolEntryDetail(toolEntry()!.id)
    expect(fullCalls()[0]?.[2]).toMatchObject({ offset: 1, limit: 2, detail: 'full' })
    expect(toolEntry()?.raw?.rawOutput).toBe(rawOutput)
  })

  it('同一区间只拉一次（并发展开共享一次在途请求）', async () => {
    vi.mocked(transport.loadSessionHistory)
      .mockResolvedValueOnce(litePage())
      .mockResolvedValue(fullPage())
    await useChatStore.getState().loadHistory(SID, CWD)
    const id = toolEntry()!.id
    await Promise.all([
      useChatStore.getState().fillToolEntryDetail(id),
      useChatStore.getState().fillToolEntryDetail(id),
    ])
    expect(fullCalls()).toHaveLength(1)
    expect(toolEntry()!.liteState).toBe('filled')
  })

  it('切会话：在途补全整包丢弃，绝不写进新会话的条目', async () => {
    let release: ((p: SessionHistoryPage) => void) | undefined
    vi.mocked(transport.loadSessionHistory)
      .mockResolvedValueOnce(litePage())
      .mockImplementationOnce(
        () => new Promise<SessionHistoryPage>((res) => (release = res)) as never,
      )
    await useChatStore.getState().loadHistory(SID, CWD)
    const id = toolEntry()!.id
    const rawBefore = toolEntry()!.raw

    const pending = useChatStore.getState().fillToolEntryDetail(id)
    // 模拟 continueSession 的切会话锚：代际 +1、视图换到另一会话。
    runtime.sessionSwitchGen += 1
    useChatStore.setState({ sessionId: 'other', cwd: CWD })
    release?.(fullPage())
    await pending

    expect(toolEntry()!.raw).toBe(rawBefore)
    // loading 是切换前就打上的；关键是结果没落地（没有 filled、正文没变）。
    expect(toolEntry()!.liteState).not.toBe('filled')
  })

  it('按需展开失败：条目转 error、占位仍在；重试再发一次请求', async () => {
    const load = vi
      .mocked(transport.loadSessionHistory)
      .mockResolvedValueOnce(litePage())
      .mockRejectedValueOnce(new Error('502'))
      .mockResolvedValueOnce(fullPage())
    await useChatStore.getState().loadHistory(SID, CWD)
    const id = toolEntry()!.id

    await useChatStore.getState().fillToolEntryDetail(id)
    expect(toolEntry()!.liteState).toBe('error')
    expect(toolEntryLitePending(toolEntry()!)).toBe(true)

    await useChatStore.getState().fillToolEntryDetail(id)
    expect(toolEntry()!.liteState).toBe('filled')
    expect(fullCalls()).toHaveLength(2)
    expect(load).toHaveBeenCalledTimes(3)
  })

  it('首屏不自动拉 full：lite 页渲染完零请求，点顶部图标才按轮补全', async () => {
    const load = vi
      .mocked(transport.loadSessionHistory)
      .mockResolvedValueOnce(litePage())
      .mockResolvedValue(fullPage())
    await useChatStore.getState().loadHistory(SID, CWD)
    const before = useChatStore.getState().entries
    expect(before.some((e) => toolEntryLitePending(e))).toBe(true)

    // 转一轮宏任务：首屏不再有 idle 期的整窗自动补全。
    await new Promise((r) => setTimeout(r, 5))
    expect(fullCalls()).toHaveLength(0)
    expect(load).toHaveBeenCalledTimes(1)
    expect(toolEntry()!.liteState).toBeUndefined()

    await fillAllLiteTurns()
    // 补全窗口按「这一轮欠正文的行」的 [msgSeq, msgSeqEnd] 闭区间算。
    expect(fullCalls()).toHaveLength(1)
    expect(fullCalls()[0]?.[2]).toMatchObject({ offset: 1, limit: 2, detail: 'full' })
    const after = useChatStore.getState().entries
    expect(after.map((e) => e.id)).toEqual(before.map((e) => e.id))
    expect(after.filter((e) => e.kind !== 'tool')).toEqual(
      before.filter((e) => e.kind !== 'tool'),
    )
    expect(toolEntry()!.liteState).toBe('filled')
  })

  // 预算闸门按需求去掉：被裁最多的正是带后台任务 / 长流式输出的会话，
  // 拦下来只会让它们整轮退化成逐条手点。被裁量仍在信封的
  // `_meta.lite.omitted` 上（条目 liteOmitted 的累计源），这里把它抬到 2MB 以上。
  it('被裁正文再大也照补：lite.omitted 超 2MB 仍发 detail=full', async () => {
    const updates = liteToolEnvelopes().map((u) => {
      const update = (u as { params: { update: { _meta: { lite: { omitted: number } } } } }).params
        .update
      update._meta.lite.omitted = 6 * 1024 * 1024
      return u
    })
    vi.mocked(transport.loadSessionHistory)
      .mockResolvedValueOnce(litePage({ updates }))
      .mockResolvedValue(fullPage())
    await useChatStore.getState().loadHistory(SID, CWD)
    expect(toolEntry()!.liteOmitted!).toBeGreaterThan(2 * 1024 * 1024)
    expect(toolEntryLitePending(toolEntry()!)).toBe(true)

    await fillAllLiteTurns()
    const full = fullCalls()
    expect(full).toHaveLength(1)
    expect(full[0]?.[2]).toMatchObject({ offset: 1, limit: 2, detail: 'full' })
    expect(toolEntry()!.liteState).toBe('filled')
    expect(toolEntryLitePending(toolEntry()!)).toBe(false)
    // 在途计数随请求落地归零（顶部进度图标的 spinner 数据源）。
    expect(useChatStore.getState().liteFillBusy ?? 0).toBe(0)
  })

  it('按需补全：极致 lite 的 search/read 把 file_matches / content 填回来', async () => {
    // 更早轮不走后台整窗补全，只在展开 / [加载] 时按 [msgSeq, msgSeqEnd] 拉
    // detail=full。host 删掉正文键后 rawOutput 仍在（只剩标量），必须替换。
    const grepLite: ToolCall = {
      toolCallId: 'g1',
      kind: 'search',
      status: 'completed',
      rawOutput: { match_count: 3, mode: 'content' },
      _meta: { lite: { omitted: 1200, msgSeqEnd: 20 } },
    }
    const readLite: ToolCall = {
      toolCallId: 'r1',
      kind: 'read',
      status: 'completed',
      rawOutput: { type: 'ReadFile', FileContent: { total_lines: 40 } },
      _meta: { lite: { omitted: 800, msgSeqEnd: 11 } },
    }
    useChatStore.setState({
      entries: [
        {
          id: 'g',
          kind: 'tool',
          title: 'grep foo',
          verb: 'Searched',
          toolCallId: 'g1',
          kindName: 'search',
          status: 'completed',
          msgSeq: 20,
          msgSeqEnd: 20,
          liteOmitted: 1200,
          raw: grepLite,
        },
        {
          id: 'r',
          kind: 'tool',
          title: 'Read a.ts',
          verb: 'Read',
          toolCallId: 'r1',
          kindName: 'read',
          status: 'completed',
          msgSeq: 11,
          msgSeqEnd: 11,
          liteOmitted: 800,
          raw: readLite,
        },
      ],
    })
    vi.mocked(transport.loadSessionHistory).mockImplementation(async (_sid, _cwd, opts) => {
      const offset = (opts as { offset?: number } | undefined)?.offset
      if (offset === 20) {
        return {
          updates: [
            env(20, {
              sessionUpdate: 'tool_call_update',
              toolCallId: 'g1',
              rawOutput: {
                match_count: 3,
                file_matches: [{ path: 'a.ts', matches: [{ lineNumber: 2, content: 'foo()' }] }],
              },
            }),
          ],
          promptStarts: [],
          totalCount: 21,
          hasMore: false,
        }
      }
      return {
        updates: [
          env(11, {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'r1',
            rawOutput: {
              type: 'ReadFile',
              FileContent: { content: 'export const foo = 1\n', total_lines: 40 },
            },
          }),
        ],
        promptStarts: [],
        totalCount: 21,
        hasMore: false,
      }
    })

    await useChatStore.getState().fillToolEntryDetail('g')
    await useChatStore.getState().fillToolEntryDetail('r')

    const g = useChatStore.getState().entries.find((e) => e.id === 'g') as Extract<
      ScrollEntry,
      { kind: 'tool' }
    >
    const r = useChatStore.getState().entries.find((e) => e.id === 'r') as Extract<
      ScrollEntry,
      { kind: 'tool' }
    >
    expect(g.liteState).toBe('filled')
    expect(r.liteState).toBe('filled')
    expect(detailIsEmpty(extractToolDetail(g.raw!, 'search'))).toBe(false)
    expect(extractToolDetail(g.raw!, 'search')).toMatchObject({
      kind: 'search',
      matchCount: 3,
      fileMatches: [{ path: 'a.ts', matches: [{ lineNumber: 2, content: 'foo()' }] }],
    })
    expect(extractToolDetail(r.raw!, 'read')).toMatchObject({
      kind: 'read',
      content: 'export const foo = 1\n',
    })
    expect(fullCalls()).toHaveLength(2)
    expect(fullCalls()[0]?.[2]).toMatchObject({ offset: 20, limit: 1, detail: 'full' })
    expect(fullCalls()[1]?.[2]).toMatchObject({ offset: 11, limit: 1, detail: 'full' })
  })

  it('更早轮翻页：只拉 lite，不自动再要一份 full', async () => {
    const load = vi
      .mocked(transport.loadSessionHistory)
      .mockResolvedValueOnce(litePage())
      .mockResolvedValue(litePage({ updates: litePage().updates?.slice(0, 3) }))
    await useChatStore.getState().loadHistory(SID, CWD)
    resetToolFillCache()
    useChatStore.setState({
      historySessionId: SID,
      historyCwd: CWD,
      historyHasMore: true,
      historyLoadedStart: 3,
      historyTotalCount: 3,
      historyLoadedCount: 1,
      historyPromptStarts: [0, 3],
    })
    load.mockClear()

    await useChatStore.getState().loadMoreHistory()
    expect(load).toHaveBeenCalledWith(SID, CWD, { offset: 0, limit: 3, detail: 'lite' })
    await new Promise((r) => setTimeout(r, 5))
    expect(fullCalls()).toHaveLength(0)
  })

  it('排队中的补全可以立刻催发（点顶部进度图标），已发出的不重复', async () => {
    vi.mocked(transport.loadSessionHistory)
      .mockResolvedValueOnce(litePage())
      .mockResolvedValue(fullPage())
    await useChatStore.getState().loadHistory(SID, CWD)
    expect(fullCalls()).toHaveLength(0)

    fillAllLiteTurns()
    await new Promise((r) => setTimeout(r, 5))
    expect(fullCalls()).toHaveLength(1)

    // 队列已空：再催一次不会多发。
    fillAllLiteTurns()
    await new Promise((r) => setTimeout(r, 5))
    expect(fullCalls()).toHaveLength(1)
  })

  // 活跃会话里重连 / 自动选 host 近路 / pending 同步都会 bump 全局代际，
  // 后台补全不能因此作废（串行队列还会把等待窗口拉到秒级）——认条目归属。
  it('代际被无关流程推进（重连 / 自动选 host）后，排队中的后台补照样落地', async () => {
    vi.mocked(transport.loadSessionHistory)
      .mockResolvedValueOnce(litePage())
      .mockResolvedValue(fullPage())
    await useChatStore.getState().loadHistory(SID, CWD)
    expect(toolEntryLitePending(toolEntry()!)).toBe(true)

    runtime.sessionSwitchGen += 1
    fillAllLiteTurns()
    await new Promise((r) => setTimeout(r, 5))

    expect(fullCalls()).toHaveLength(1)
    expect(toolEntry()!.liteState).toBe('filled')
    expect(toolEntryLitePending(toolEntry()!)).toBe(false)
  })

  // 同一条判别反过来：请求**在途期间**视图被整批重建（新 id）→ 迟到的正文
  // 必须整包丢弃，不能写进陌生行。（重建发生在发请求之前不算竞态：那时候选
  // 就是重建后的那批行，填的是同一会话同一窗口的正确正文。）
  it('补全在途时条目被重建 → 迟到的结果整包丢弃', async () => {
    let resolveFetch!: (p: SessionHistoryPage) => void
    vi.mocked(transport.loadSessionHistory)
      .mockResolvedValueOnce(litePage())
      .mockImplementationOnce(
        () => new Promise<SessionHistoryPage>((r) => {
          resolveFetch = r
        }),
      )
    await useChatStore.getState().loadHistory(SID, CWD)
    const before = useChatStore.getState().entries

    fillAllLiteTurns()
    await new Promise((r) => setTimeout(r, 0)) // 让 fillToolBodies 真的把请求发出去

    useChatStore.setState({
      entries: before.map((e) => ({ ...e, id: `rebuilt-${e.id}` })),
    })
    resolveFetch(fullPage())
    await new Promise((r) => setTimeout(r, 5))

    expect(fullCalls()).toHaveLength(1)
    const after = useChatStore.getState().entries
    expect(after.every((e) => e.kind !== 'tool' || e.liteState === undefined)).toBe(true)
    const rebuilt = after.find((e) => e.kind === 'tool')!
    expect(toolEntryLitePending(rebuilt)).toBe(true)
  })

  it('进度读数：只看行欠不欠正文——未补报数、补齐空串', async () => {
    vi.mocked(transport.loadSessionHistory)
      .mockResolvedValueOnce(litePage())
      .mockResolvedValue(fullPage())
    await useChatStore.getState().loadHistory(SID, CWD)
    // 裁过、还没补 → 1 行待补。
    expect(liteFillSummary(useChatStore.getState())).toBe('1.0.0')

    fillAllLiteTurns()
    await new Promise((r) => setTimeout(r, 5))
    // 补齐 → 图标消失。
    expect(liteFillSummary(useChatStore.getState())).toBe('')

    // 旗标与行状态不同步（最新一页是全量、上滑翻出的旧页是 lite）时以行为准：
    // 带着 liteOmitted 的行仍然报数，图标不会因为旗标是另一页而消失。
    const owed = useChatStore
      .getState()
      .entries.find((e) => e.kind === 'tool') as Extract<ScrollEntry, { kind: 'tool' }>
    useChatStore.setState({
      entries: [{ ...owed, liteState: undefined, liteOmitted: 4096 }],
    })
    expect(liteFillSummary(useChatStore.getState())).toBe('1.0.0')
  })

  it('host 透传回退（整页无 msgSeq）：不显示死占位，主动补全按 turnIndex 回填正文', async () => {
    // agent 透传路径的响应不带 msgSeq（bridge 的 _x.ai/session/updates 回退
    // 分支）——区间补算不出窗口，此时占位行必须是不可点的（否则用户点开
    // 永远拿不回正文）；turnIndex 窗口的整轮补全按 toolCallId 匹配，照旧生效。
    const dropSeq = (page: SessionHistoryPage): SessionHistoryPage => ({
      ...page,
      updates: (page.updates ?? []).map((raw) => {
        const { msgSeq: _drop, ...rest } = raw as { msgSeq?: number } & Record<string, unknown>
        return rest
      }),
    })
    vi.mocked(transport.loadSessionHistory)
      .mockResolvedValueOnce(dropSeq(litePage()))
      .mockResolvedValue(dropSeq(fullPage()))
    await useChatStore.getState().loadHistory(SID, CWD)

    const e = toolEntry()!
    // 裁过的事实记下了（补全候选要用），但没有补全坐标 → 不显示占位。
    expect(e.liteOmitted).toBeGreaterThan(0)
    expect(e.msgSeq).toBeUndefined()
    expect(toolEntryLitePending(e)).toBe(false)
    expect(toolEntryNeedsFill(e)).toBe(false)

    await fillAllLiteTurns()
    const full = fullCalls()
    expect(full).toHaveLength(1)
    expect(full[0]?.[2]).toMatchObject({ turnIndex: 1, detail: 'full' })
    const filled = toolEntry()!
    expect(filled.liteState).toBe('filled')
    expect((filled.raw?.rawOutput as { Bash?: { output?: unknown } })?.Bash?.output).toBeTypeOf(
      'string',
    )
  })

  it.each(['展开', '批量'])('Grok 无 msgSeq 的回退页按流补回交错思考正文（%s）', async mode => {
    const page = (lite: boolean) => {
      const thought = (streamStartMs: number, text: string) => ({
        sessionUpdate: 'agent_thought_chunk',
        content: lite ? { type: 'text', omitted: 20 } : { type: 'text', text },
        _meta: {
          streamStartMs, thoughtStartMs: streamStartMs, thoughtEndMs: streamStartMs + 2000,
          ...(lite ? { lite: { omitted: 20 } } : {}),
        },
      })
      const updates = [
        { sessionUpdate: 'user_message_chunk', content: '问题' },
        thought(T0, '甲'),
        { sessionUpdate: 'agent_message_chunk', content: '回答', _meta: { streamStartMs: T0 } },
        thought(T0, '乙'),
        thought(T0 + 5000, '丙'),
        { sessionUpdate: 'turn_completed', stop_reason: 'end_turn' },
      ].map(update => ({ method: 'session/update', params: { sessionId: SID, update } }))
      return { updates, promptStarts: [0], totalCount: updates.length }
    }
    vi.mocked(transport.loadSessionHistory)
      .mockResolvedValueOnce({ ...page(true), projected: 'lite' })
      .mockResolvedValue(page(false))
    await useChatStore.getState().loadHistory(SID, CWD)
    const thoughts = () => useChatStore.getState().entries.filter(e => e.kind === 'thought')
    expect(thoughts()).toHaveLength(2)
    if (mode === '展开') useChatStore.getState().toggleThought(thoughts()[0].id)
    else await fillAllLiteTurns()
    await vi.waitFor(() => expect(thoughts()).toMatchObject([
      { text: '甲乙', elapsed: '2.0s', liteState: 'filled' },
      { text: '丙', elapsed: '2.0s', liteState: 'filled' },
    ]))
    expect(fullCalls()).toHaveLength(1)
    expect(fullCalls()[0]?.[2]).toEqual({ turnIndex: 1, detail: 'full' })
  })

  it('补全失败静默：不打 loading / error，也不改 UI', async () => {
    vi.mocked(transport.loadSessionHistory)
      .mockResolvedValueOnce(litePage())
      .mockRejectedValueOnce(new Error('502'))
    await useChatStore.getState().loadHistory(SID, CWD)
    await fillAllLiteTurns()
    const e = toolEntry()!
    expect(e.liteState).toBeUndefined()
    expect(toolEntryLitePending(e)).toBe(true)
    expect(useChatStore.getState().liteFillBusy ?? 0).toBe(0)
  })

  it('多轮 lite 场景：识别有多少个 lite 轮，并发发起 full 请求补全', async () => {
    // 构造多轮 entries：Turn 1（带 lite 工具）、Turn 2（无 lite）、Turn 3（带 lite 工具）
    const t1Tool: ScrollEntry = {
      id: 't-turn1',
      kind: 'tool',
      title: 'ReadFile file1.txt',
      verb: 'ReadFile',
      kindName: 'read_file',
      status: 'completed',
      toolCallId: 'tc-turn1',
      msgSeq: 10,
      msgSeqEnd: 15,
      liteOmitted: 1024,
      raw: {
        toolCallId: 'tc-turn1',
        kind: 'read_file',
        status: 'completed',
        rawOutput: { ReadFile: { output: { omitted: 1024 } } },
        _meta: { lite: { omitted: 1024, fields: ['rawOutput.output'] } },
      } as unknown as ToolCall,
    }
    const t3Tool: ScrollEntry = {
      id: 't-turn3',
      kind: 'tool',
      title: 'Bash build.sh',
      verb: 'Bash',
      kindName: 'execute',
      status: 'completed',
      toolCallId: 'tc-turn3',
      msgSeq: 50,
      msgSeqEnd: 55,
      liteOmitted: 2048,
      raw: {
        toolCallId: 'tc-turn3',
        kind: 'execute',
        status: 'completed',
        rawOutput: { Bash: { output: { omitted: 2048 } } },
        _meta: { lite: { omitted: 2048, fields: ['rawOutput.output'] } },
      } as unknown as ToolCall,
    }

    useChatStore.setState({
      sessionId: SID,
      cwd: CWD,
      entries: [
        // Turn 1
        { id: 'u1', kind: 'user', text: '查看文件 1', msgSeq: 0 },
        t1Tool,
        { id: 'a1', kind: 'assistant', text: '文件 1 已查看', msgSeq: 16 },
        // Turn 2（无 lite 工具）
        { id: 'u2', kind: 'user', text: '修改文件', msgSeq: 20 },
        { id: 'a2', kind: 'assistant', text: '修改完毕', msgSeq: 30 },
        // Turn 3
        { id: 'u3', kind: 'user', text: '构建项目', msgSeq: 40 },
        t3Tool,
        { id: 'a3', kind: 'assistant', text: '构建完成', msgSeq: 60 },
      ],
    })

    expect(liteFillSummary(useChatStore.getState())).toBe('2.0.0')

    vi.mocked(transport.loadSessionHistory).mockImplementation(async (_sid, _cwd, opts) => {
      if (opts?.offset === 10) {
        return {
          sessionId: SID,
          updates: [
            env(10, {
              sessionUpdate: 'tool_call',
              toolCallId: 'tc-turn1',
              status: 'completed',
              rawOutput: { ReadFile: { output: '文件 1 完整内容' } },
            }),
          ],
        }
      }
      if (opts?.offset === 50) {
        return {
          sessionId: SID,
          updates: [
            env(50, {
              sessionUpdate: 'tool_call',
              toolCallId: 'tc-turn3',
              status: 'completed',
              rawOutput: { Bash: { output: '构建成功 100%' } },
            }),
          ],
        }
      }
      return { sessionId: SID, updates: [] }
    })

    // 点击主动补全
    await fillAllLiteTurns()

    // 两个 lite 轮并发发起了 full 请求
    const calls = vi.mocked(transport.loadSessionHistory).mock.calls.filter(
      ([, , opts]) => opts?.detail === 'full',
    )
    expect(calls).toHaveLength(2)
    expect(calls.some(([, , opts]) => opts?.offset === 10 && opts?.limit === 6)).toBe(true)
    expect(calls.some(([, , opts]) => opts?.offset === 50 && opts?.limit === 6)).toBe(true)

    // 两轮条目的正文均成功填回
    const entriesAfter = useChatStore.getState().entries
    const t1After = entriesAfter.find((e) => e.id === 't-turn1') as Extract<ScrollEntry, { kind: 'tool' }>
    const t3After = entriesAfter.find((e) => e.id === 't-turn3') as Extract<ScrollEntry, { kind: 'tool' }>
    expect(t1After.liteState).toBe('filled')
    expect(t3After.liteState).toBe('filled')
    expect((t1After.raw?.rawOutput as { ReadFile: { output: string } }).ReadFile.output).toBe(
      '文件 1 完整内容',
    )
    expect((t3After.raw?.rawOutput as { Bash: { output: string } }).Bash.output).toBe('构建成功 100%')

    // 进度读数清空（无欠正文行）
    expect(liteFillSummary(useChatStore.getState())).toBe('')

    // 再次点击不产生重复请求
    await fillAllLiteTurns()
    const callsAfter = vi.mocked(transport.loadSessionHistory).mock.calls.filter(
      ([, , opts]) => opts?.detail === 'full',
    )
    expect(callsAfter).toHaveLength(2)
  })

  it('多轮并发补全在途去重：请求未返回时再次触发不重复发网络请求', async () => {
    let resolveTurn1!: (p: SessionHistoryPage) => void
    let resolveTurn2!: (p: SessionHistoryPage) => void
    const p1 = new Promise<SessionHistoryPage>((r) => {
      resolveTurn1 = r
    })
    const p2 = new Promise<SessionHistoryPage>((r) => {
      resolveTurn2 = r
    })

    useChatStore.setState({
      sessionId: SID,
      cwd: CWD,
      entries: [
        { id: 'u1', kind: 'user', text: 'turn 1', msgSeq: 0 },
        {
          id: 't1',
          kind: 'tool',
          title: 't1',
          verb: 'tool',
          toolCallId: 'c1',
          msgSeq: 1,
          msgSeqEnd: 2,
          liteOmitted: 100,
          raw: { toolCallId: 'c1', rawOutput: { output: { omitted: 100 } } } as unknown as ToolCall,
        },
        { id: 'u2', kind: 'user', text: 'turn 2', msgSeq: 10 },
        {
          id: 't2',
          kind: 'tool',
          title: 't2',
          verb: 'tool',
          toolCallId: 'c2',
          msgSeq: 11,
          msgSeqEnd: 12,
          liteOmitted: 200,
          raw: { toolCallId: 'c2', rawOutput: { output: { omitted: 200 } } } as unknown as ToolCall,
        },
      ],
    })

    vi.mocked(transport.loadSessionHistory).mockImplementation(async (_sid, _cwd, opts) => {
      if (opts?.offset === 1) return p1
      if (opts?.offset === 11) return p2
      return { updates: [] } as never
    })

    // 第一次并发触发
    const flush1 = fillAllLiteTurns()
    // 第二次连续点击触发
    const flush2 = fillAllLiteTurns()

    // 仅针对两轮发出了各 1 次在途请求（共 2 次，不重发）
    const calls = vi.mocked(transport.loadSessionHistory).mock.calls.filter(
      ([, , opts]) => opts?.detail === 'full',
    )
    expect(calls).toHaveLength(2)

    resolveTurn1({
      updates: [env(1, { sessionUpdate: 'tool_call', toolCallId: 'c1', rawOutput: { output: 'body1' } })],
    } as never)
    resolveTurn2({
      updates: [env(11, { sessionUpdate: 'tool_call', toolCallId: 'c2', rawOutput: { output: 'body2' } })],
    } as never)

    await Promise.all([flush1, flush2])
    expect(useChatStore.getState().entries.every((e) => e.kind !== 'tool' || e.liteState === 'filled')).toBe(
      true,
    )
  })
})

describe('补全合并纯函数', () => {
  it('补全工具正文时，终态的空说明不会清掉调用时的说明', () => {
    const bodies = extractToolBodies([
      env(1, { sessionUpdate: 'tool_call', toolCallId: 'bash', rawInput: { command: 'ls', description: 'List files' } }),
      env(2, { sessionUpdate: 'tool_call_update', toolCallId: 'bash', rawInput: { description: '' }, rawOutput: 'ok' }),
    ])
    expect(bodies.get('bash')?.rawInput).toMatchObject({ command: 'ls', description: 'List files' })
  })

  it('extractToolBodies：同 call 后到覆盖；非工具信封忽略', () => {
    const bodies = extractToolBodies([
      ...fullToolEnvelopes(),
      env(9, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'x' } }),
    ])
    expect(bodies.has('9')).toBe(false)
    expect((bodies.get('c1')?.rawOutput as { Bash: { output: string } }).Bash.output).toContain(
      'total 8',
    )
    expect(bodies.get('c1')?.hasContent).toBe(true)
    expect(bodies.get('c1')?.rawInput).toEqual({ command: 'ls -al' })
  })

  it('applyToolBodies：只动 raw.rawInput / rawOutput / content / liteState，并抹掉 lite 标记', () => {
    const bodies = extractToolBodies(fullToolEnvelopes())
    const entries: ScrollEntry[] = [
      { id: 'u', kind: 'user', text: '跑一下', msgSeq: 0 },
      {
        id: 't',
        kind: 'tool',
        title: 'ls -al',
        verb: 'Ran',
        toolCallId: 'c1',
        status: 'completed',
        msgSeq: 1,
        msgSeqEnd: 2,
        liteOmitted: 1200,
        raw: {
          toolCallId: 'c1',
          kind: 'execute',
          status: 'completed',
          content: [{ type: 'content', omitted: 900 }],
          rawOutput: { Bash: { output: { omitted: 300 }, exit_code: 0 } },
          _meta: { lite: { omitted: 300, fields: ['rawOutput.output'] } },
        } as ToolCall,
      },
    ]
    const once = applyToolBodies(entries, bodies)
    // 非工具条目连引用都不变。
    expect(once[0]).toBe(entries[0])
    const t = once[1] as Extract<ScrollEntry, { kind: 'tool' }>
    expect(t.liteState).toBe('filled')
    expect((t.raw as ToolCall).content).toEqual([
      { type: 'content', content: { type: 'text', text: '$ ls -al' } },
    ])
    expect(((t.raw as ToolCall)._meta as { lite?: unknown }).lite).toBeUndefined()
    expect(t.status).toBe('completed')
    // rawInput 也回填：full 页里那条 tool_call 的参数。
    expect((t.raw as ToolCall).rawInput).toEqual({ command: 'ls -al' })
    // 幂等：再填一次没有变化 → 原数组引用。
    expect(applyToolBodies(once, bodies)).toBe(once)
  })

  /**
   * B 类根治：lite 的 rawInput 白名单只留行头键（pattern / path / glob …），
   * 展开卡片要用的参数（search 的 output_mode / -i / multiline、use_tool 的
   * tool_input、generic 参数）只在 full 页里。正文补全不碰 rawInput，必须
   * 在这里合并回来，否则这些参数在 lite 回放里永久缺失。
   */
  it('补全把 full 的 rawInput 合并回 lite 行（展开卡片参数不再缺）', () => {
    const fullInput = {
      pattern: 'foo',
      path: '/w',
      output_mode: 'files_with_matches',
      '-i': true,
      multiline: true,
    }
    const bodies = extractToolBodies([
      env(1, { sessionUpdate: 'tool_call', toolCallId: 'c9', kind: 'search', rawInput: fullInput }),
      env(2, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'c9',
        status: 'completed',
        rawOutput: { Grep: { match_count: 3 } },
      }),
    ])
    const entries: ScrollEntry[] = [
      {
        id: 't',
        kind: 'tool',
        title: 'grep foo',
        verb: 'Searched',
        toolCallId: 'c9',
        kindName: 'search',
        status: 'completed',
        msgSeq: 1,
        msgSeqEnd: 2,
        liteOmitted: 40,
        raw: {
          toolCallId: 'c9',
          kind: 'search',
          status: 'completed',
          // lite 投影后的样子：白名单只留 pattern / path。
          rawInput: { pattern: 'foo', path: '/w' },
          rawOutput: { Grep: { match_count: 3 } },
          _meta: { lite: { omitted: 40, fields: ['rawInput.output_mode'] } },
        } as ToolCall,
      },
    ]
    const row = applyToolBodies(entries, bodies)[0] as Extract<ScrollEntry, { kind: 'tool' }>
    expect((row.raw as ToolCall).rawInput).toEqual(fullInput)
    // 展开卡片按完整参数渲染：不再回落成 mode: content、开关也不丢。
    expect(extractToolDetail(row.raw as ToolCall, 'search')).toMatchObject({
      outputMode: 'files',
      caseInsensitive: true,
      multiline: true,
    })
  })

  /**
   * host 对 command 仍按 512/256 封顶（lite 可以裁），但 full 里有完整命令：
   * 补全必须用 full 的值覆盖「…[已省略 N 字节]」截断串，否则展开后命令永远
   * 只剩开头。
   */
  it('补全用 full 的完整 command 覆盖 lite 的「…[已省略 N 字节]」截断串', () => {
    const cmd = 'ha' + 'x'.repeat(618)
    const bodies = extractToolBodies([
      env(1, {
        sessionUpdate: 'tool_call',
        toolCallId: 'c8',
        kind: 'execute',
        rawInput: { command: cmd, timeout: 300 },
      }),
      env(2, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'c8',
        rawOutput: { Bash: { output: 'ok', exit_code: 0 } },
      }),
    ])
    const entries: ScrollEntry[] = [
      {
        id: 't',
        kind: 'tool',
        title: 'Run',
        verb: 'Ran',
        toolCallId: 'c8',
        kindName: 'execute',
        raw: {
          toolCallId: 'c8',
          kind: 'execute',
          // host 投影后的截断形态：前 256 字节 + 省略后缀。
          rawInput: { command: 'ha' + 'x'.repeat(254) + '…[已省略 364 字节]', timeout: 300 },
          rawOutput: { Bash: { output: 'ok', exit_code: 0 } },
          _meta: { lite: { omitted: 364, fields: ['rawInput.command'] } },
        } as ToolCall,
      },
    ]
    const row = applyToolBodies(entries, bodies)[0] as Extract<ScrollEntry, { kind: 'tool' }>
    expect((row.raw as ToolCall).rawInput).toEqual({ command: cmd, timeout: 300 })
    expect(extractToolDetail(row.raw as ToolCall, 'execute')).toMatchObject({ command: cmd })
  })

  it('没带 lite 标记的行不动 rawInput（live 写的可能比快照新）', () => {
    const bodies = extractToolBodies([
      env(1, { sessionUpdate: 'tool_call', toolCallId: 'c9', rawInput: { pattern: 'old' } }),
      env(2, { sessionUpdate: 'tool_call_update', toolCallId: 'c9', rawOutput: { Grep: {} } }),
    ])
    const entries: ScrollEntry[] = [
      {
        id: 't',
        kind: 'tool',
        title: 'grep',
        verb: 'Searched',
        toolCallId: 'c9',
        kindName: 'search',
        raw: {
          toolCallId: 'c9',
          kind: 'search',
          rawInput: { pattern: 'live' },
          rawOutput: { Grep: {} },
        } as ToolCall,
      },
    ]
    const row = applyToolBodies(entries, bodies)[0] as Extract<ScrollEntry, { kind: 'tool' }>
    expect((row.raw as ToolCall).rawInput).toEqual({ pattern: 'live' })
  })

  /**
   * host lite.go 每种裁法各一条：投影删正文键 / 长字符串，只留标量。
   * 补全必须把 full 正文换上去，不能把骨架当成 live 拒填。
   */
  it.each([
    {
      name: 'execute/bash（删 output）',
      kindName: 'execute',
      liteRaw: { exit_code: 0, truncated: false, signal: null },
      fullRaw: { exit_code: 0, truncated: false, output: 'total 8\ndrwxr-x .\n', output_for_prompt: 'p'.repeat(20) },
      before: (raw: ToolCall) => {
        const d = extractToolDetail(raw, 'execute')
        expect(d).toMatchObject({ kind: 'execute', output: undefined })
        expect(toolBodyStillOwed(raw)).toBe(true)
      },
      after: (raw: ToolCall) => {
        expect(extractToolDetail(raw, 'execute')).toMatchObject({
          kind: 'execute',
          output: expect.stringContaining('total 8'),
        })
      },
    },
    {
      name: 'read（删 content / content_concise）',
      kindName: 'read',
      liteRaw: { type: 'ReadFile', FileContent: { total_lines: 1200, offset: 0, limit: 10 } },
      fullRaw: {
        type: 'ReadFile',
        FileContent: { content: 'package main\n', raw_output: 'package main\n', total_lines: 1200, offset: 0, limit: 10 },
      },
      before: (raw: ToolCall) => {
        expect(detailIsEmpty(extractToolDetail(raw, 'read'))).toBe(true)
        expect(toolBodyStillOwed(raw)).toBe(true)
      },
      after: (raw: ToolCall) => {
        expect(extractToolDetail(raw, 'read')).toMatchObject({ kind: 'read', content: 'package main\n' })
      },
    },
    {
      name: 'search/grep（删 file_matches / stdout，留 match_count）',
      kindName: 'search',
      liteRaw: { match_count: 25, mode: 'content', total_lines: 25 },
      fullRaw: {
        match_count: 25,
        mode: 'content',
        total_lines: 25,
        file_matches: [{ path: 'a.ts', matches: [{ lineNumber: 2, content: 'xx' }] }],
        stdout: 'a.ts:2:xx\n',
      },
      before: (raw: ToolCall) => {
        expect(extractToolDetail(raw, 'search')).toMatchObject({
          kind: 'search',
          matchCount: 25,
          fileMatches: [],
        })
        expect(toolHeaderExtra(raw, 'search', false)?.suffix).toMatch(/25 matches/)
        expect(toolBodyStillOwed(raw)).toBe(true)
      },
      after: (raw: ToolCall) => {
        expect(extractToolDetail(raw, 'search')).toMatchObject({
          kind: 'search',
          matchCount: 25,
          fileMatches: [{ path: 'a.ts', matches: [{ lineNumber: 2, content: 'xx' }] }],
        })
      },
    },
    {
      name: 'edit（删 old_string / new_string，留 insertions）',
      kindName: 'edit',
      liteRaw: {
        type: 'EditsApplied',
        insertions: 12,
        deletions: 3,
        edit_count: 1,
        file_path: '/ws/pkg/main.go',
        edits: [{ details: {} }],
      },
      fullRaw: {
        SearchReplace: {
          EditsApplied: {
            details: [{ old_string: 'a\n', new_string: 'b\n', new_line: 1 }],
          },
        },
      },
      before: (raw: ToolCall) => {
        const d = extractToolDetail(raw, 'edit')
        expect(d).toMatchObject({ kind: 'edit', lines: [] })
        expect(toolBodyStillOwed(raw)).toBe(true)
      },
      after: (raw: ToolCall) => {
        const d = extractToolDetail(raw, 'edit')
        expect(d.kind).toBe('edit')
        if (d.kind === 'edit') expect(d.lines.length).toBeGreaterThan(0)
      },
    },
    {
      name: 'read/image（删 data，留 mimeType）',
      kindName: 'read',
      liteRaw: { type: 'ReadFile', ImageContent: { mime_type: 'image/png' } },
      fullRaw: { type: 'ReadFile', ImageContent: { data: 'aGk=', mime_type: 'image/png' } },
      before: (raw: ToolCall) => {
        expect(extractToolDetail(raw, 'read')).toMatchObject({ kind: 'read', media: 'image', content: undefined })
        expect(toolBodyStillOwed(raw)).toBe(true)
      },
      after: (raw: ToolCall) => {
        expect(extractToolDetail(raw, 'read')).toMatchObject({ kind: 'read', media: 'image', content: 'aGk=' })
      },
    },
    {
      name: 'mcp/unknown（删 content 数组，留 isError / 短 meta）',
      kindName: 'use_tool',
      liteRaw: { isError: false, meta: { note: '短说明', count: 7 } },
      fullRaw: {
        isError: false,
        meta: { note: '短说明', count: 7 },
        content: [{ type: 'text', text: 'hello from mcp' }],
      },
      before: (raw: ToolCall) => {
        expect(toolBodyStillOwed(raw)).toBe(true)
      },
      after: (raw: ToolCall) => {
        const d = extractToolDetail(raw, 'use_tool')
        expect(d.kind).toBe('use_tool')
        if (d.kind === 'use_tool') expect(d.output).toMatch(/hello from mcp/)
      },
    },
    {
      name: 'plan（删 plan_content，留 ok）',
      kindName: 'other',
      liteRaw: { ok: true, type: 'PlanReady' },
      fullRaw: { ok: true, type: 'PlanReady', plan_content: '# 计划正文\n- a\n' },
      before: (raw: ToolCall) => {
        expect(planDocFromEntries([{ id: 'p', kind: 'tool', title: 'Plan', verb: 'Ran', raw }])).toBeUndefined()
        expect(toolBodyStillOwed(raw)).toBe(true)
      },
      after: (raw: ToolCall) => {
        expect(planDocFromEntries([{ id: 'p', kind: 'tool', title: 'Plan', verb: 'Ran', raw }])).toContain('计划正文')
      },
    },
    {
      name: 'list_dir（删 output）',
      kindName: 'list_dir',
      liteRaw: { path: '/ws', entry_count: 2 },
      fullRaw: { path: '/ws', entry_count: 2, output: 'a.ts\nb.ts\n' },
      before: (raw: ToolCall) => {
        expect(extractToolDetail(raw, 'list_dir')).toMatchObject({ kind: 'list_dir', output: undefined })
        expect(toolBodyStillOwed(raw)).toBe(true)
      },
      after: (raw: ToolCall) => {
        expect(extractToolDetail(raw, 'list_dir')).toMatchObject({ kind: 'list_dir', output: 'a.ts\nb.ts\n' })
      },
    },
    {
      name: 'fetch（content 整键删除）',
      kindName: 'fetch',
      liteRaw: { status_code: 200, content_type: 'text/html' },
      fullRaw: { status_code: 200, content_type: 'text/html' },
      fullContent: [{ type: 'content', content: { type: 'text', text: '<html>ok</html>' } }],
      before: (raw: ToolCall) => {
        expect(extractToolDetail(raw, 'fetch')).toMatchObject({ kind: 'fetch', output: undefined })
        expect(toolBodyStillOwed(raw)).toBe(true)
      },
      after: (raw: ToolCall) => {
        expect(extractToolDetail(raw, 'fetch')).toMatchObject({ kind: 'fetch', output: '<html>ok</html>' })
      },
    },
    {
      name: 'web_search（删 content，留 citations）',
      kindName: 'search',
      liteRaw: { citations: ['https://example.com/a'] },
      fullRaw: { content: 'search snippet here', citations: ['https://example.com/a'] },
      liteInput: { variant: 'WebSearch', query: 'foo' },
      fullInput: { variant: 'WebSearch', query: 'foo' },
      before: (raw: ToolCall) => {
        const d = extractToolDetail(raw, 'search')
        expect(d.kind).toBe('web_search')
        if (d.kind === 'web_search') expect(d.content).toBeUndefined()
        expect(toolBodyStillOwed(raw)).toBe(true)
      },
      after: (raw: ToolCall) => {
        expect(extractToolDetail(raw, 'search')).toMatchObject({
          kind: 'web_search',
          content: 'search snippet here',
        })
      },
    },
    {
      name: 'search_tool（删 content JSON，留 result_count）',
      kindName: 'search_tool',
      liteRaw: { result_count: 1 },
      fullRaw: {
        result_count: 1,
        content: JSON.stringify({
          results: [{ server: 'fs', tools: [{ tool_name: 'read_file', description: 'read', score: 1 }] }],
        }),
      },
      liteInput: { variant: 'SearchTool', query: 'read' },
      fullInput: { variant: 'SearchTool', query: 'read' },
      before: (raw: ToolCall) => {
        expect(extractToolDetail(raw, 'search_tool')).toMatchObject({ kind: 'search_tool', results: [] })
        expect(toolBodyStillOwed(raw)).toBe(true)
      },
      after: (raw: ToolCall) => {
        const d = extractToolDetail(raw, 'search_tool')
        expect(d.kind).toBe('search_tool')
        if (d.kind === 'search_tool') expect(d.results).toHaveLength(1)
      },
    },
    {
      name: '未知键长字符串（host 按 ≥512 字节删，不在正文键清单里）',
      kindName: 'other',
      liteRaw: { ok: true, count: 8 },
      fullRaw: { ok: true, count: 8, result: 'z'.repeat(600) },
      before: (raw: ToolCall) => {
        expect((raw.rawOutput as { result?: string }).result).toBeUndefined()
        expect(toolBodyStillOwed(raw)).toBe(true)
      },
      after: (raw: ToolCall) => {
        expect((raw.rawOutput as { result: string }).result).toHaveLength(600)
      },
    },
    {
      name: '未知 lines 数组（host 2048 预算整键删除，元素 <512）',
      kindName: 'other',
      liteRaw: { count: 2 },
      fullRaw: { count: 2, lines: ['y'.repeat(400), 'y'.repeat(390)] },
      before: (raw: ToolCall) => {
        expect((raw.rawOutput as { lines?: unknown }).lines).toBeUndefined()
        expect(toolBodyStillOwed(raw)).toBe(true)
      },
      after: (raw: ToolCall) => {
        const lines = (raw.rawOutput as { lines: string[] }).lines
        expect(lines[0]).toHaveLength(400)
        expect(lines[1]).toHaveLength(390)
      },
    },
  ])('$name', ({ kindName, liteRaw, fullRaw, fullContent, liteInput, fullInput, before, after }) => {
    const id = `c-${kindName}`
    const lite: ToolCall = {
      toolCallId: id,
      kind: kindName,
      status: 'completed',
      rawOutput: liteRaw,
      ...(liteInput ? { rawInput: liteInput } : {}),
      _meta: { lite: { omitted: 4096 } },
    }
    before(lite)
    const bodies = extractToolBodies([
      env(1, {
        sessionUpdate: 'tool_call_update',
        toolCallId: id,
        rawOutput: fullRaw,
        ...(fullContent ? { content: fullContent } : {}),
        ...(fullInput ? { rawInput: fullInput } : {}),
      }),
    ])
    const filled = applyToolBodies(
      [
        {
          id: 't',
          kind: 'tool',
          title: kindName,
          verb: 'Ran',
          toolCallId: id,
          kindName,
          status: 'completed',
          msgSeq: 1,
          msgSeqEnd: 1,
          liteOmitted: 4096,
          raw: lite,
        },
      ],
      bodies,
    )
    const row = filled[0] as Extract<ScrollEntry, { kind: 'tool' }>
    expect(row.liteState).toBe('filled')
    expect(((row.raw as ToolCall)._meta as { lite?: unknown }).lite).toBeUndefined()
    after(row.raw!)
  })

  it('live 已写入的正文不被历史快照覆盖（骨架补全不得误伤）', () => {
    const bodies = extractToolBodies([
      env(2, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'c1',
        // 快照比 live 多一个正文键：不得因此把整段 rawOutput 换成旧终态。
        rawOutput: {
          Bash: { output: '历史快照里的旧终态', output_for_prompt: '旧 prompt 正文', exit_code: 0 },
        },
        content: [{ type: 'content', content: { type: 'text', text: '$ ls -al' } }],
      }),
    ])
    const entries: ScrollEntry[] = [
      {
        id: 't',
        kind: 'tool',
        title: 'ls -al',
        verb: 'Ran',
        toolCallId: 'c1',
        status: 'completed',
        msgSeq: 1,
        msgSeqEnd: 2,
        liteOmitted: 900,
        raw: {
          toolCallId: 'c1',
          kind: 'execute',
          status: 'completed',
          rawOutput: { Bash: { output: 'live 终态', exit_code: 0 } },
          content: [{ type: 'content', omitted: 900 }],
          _meta: { lite: { omitted: 900, fields: ['content'] } },
        } as ToolCall,
      },
    ]
    const once = applyToolBodies(entries, bodies)
    const t = once[0] as Extract<ScrollEntry, { kind: 'tool' }>
    expect((t.raw?.rawOutput as { Bash: { output: string } }).Bash.output).toBe('live 终态')
    expect(t.raw?.content).toEqual([
      { type: 'content', content: { type: 'text', text: '$ ls -al' } },
    ])
  })
})

describe('lite 裁正文后的渲染判定', () => {
  it('toolBodyOmitted 认 _meta.lite 与正文占位；detailIsEmpty 认各 kind 空态', () => {
    expect(liteOmittedBytes({ omitted: 300 })).toBe(300)
    // 只有 omitted 一个键才算占位；工具自带的 omitted 字段不算。
    expect(liteOmittedBytes({ omitted: 3, other: 1 })).toBeUndefined()
    const cut: ToolCall = {
      kind: 'search',
      rawOutput: { Grep: { file_matches: [], matches: [{ content: { omitted: 9 } }] } },
      _meta: { lite: { omitted: 9, fields: ['file_matches[0].matches[0].content'] } },
    }
    expect(toolBodyOmitted(cut)).toBe(true)
    expect(toolBodyOmitted({ kind: 'search', rawOutput: { Grep: { match_count: 0 } } })).toBe(false)
    // 兜底预算把整块 rawOutput 换成 {omitted} → match_count 丢了，detailIsEmpty
    // 为真（渲染层据此改说「已省略」，不再报 (no matches)）。
    const d = extractToolDetail(
      { kind: 'search', rawInput: { pattern: 'foo' }, rawOutput: { omitted: 4200 } },
      'search',
    )
    expect(detailIsEmpty(d)).toBe(true)
    // 表头摘要：裁过 → 不给空态；没裁 → 保持今天的 (no matches)。
    expect(toolHeaderExtra(cut, 'search', false)?.suffix).toBeUndefined()
    expect(
      toolHeaderExtra(
        { kind: 'search', rawInput: { pattern: 'foo' }, rawOutput: {} },
        'search',
        false,
      )?.suffix,
    ).toBe(' (no matches)')
  })

  it('lite 占位算「有详情」：行照样可折叠 / 展开', () => {
    const raw: ToolCall = {
      kind: 'execute',
      rawOutput: { Bash: { output: { omitted: 300 }, exit_code: 0 } },
      _meta: { lite: { omitted: 300, fields: ['rawOutput.output'] } },
    }
    expect(toolHasExpandableBody(raw, 'execute')).toBe(true)
    expect(
      entryFoldable({
        id: 't',
        kind: 'tool',
        title: 'ls',
        verb: 'Ran',
        raw: { kind: 'execute' },
        liteOmitted: 300,
      }),
    ).toBe(true)
  })
})

describe('恢复会话统一走 resume', () => {
  it('resume 失败与成功都不追加 loadSession', async () => {
    vi.useFakeTimers()
    try {
      vi.mocked(transport.loadSessionHistory).mockResolvedValue({
        updates: [],
        promptStarts: [],
        totalCount: 0,
        hasMore: false,
      } as never)
      vi.mocked(transport.sessionStats).mockResolvedValue({} as never)
      vi.mocked(transport.gitInfo).mockResolvedValue({} as never)
      vi.mocked(transport.status).mockResolvedValue({} as never)
      const resume = vi.mocked(transport.sessionResume).mockRejectedValue(new Error('no resume'))

      await useChatStore.getState().continueSession(SID, CWD)
      expect(resume).toHaveBeenCalledTimes(1)

      useChatStore.setState({ historyLoading: false, historyLoadingMore: false })
      resume.mockResolvedValue({} as never)
      await useChatStore.getState().continueSession(SID, CWD)
      expect(resume).toHaveBeenCalledTimes(2)
    } finally {
      clearContinueSessionTimer()
      vi.useRealTimers()
    }
  })
})

describe('lite 信封的去重键', () => {
  it('带 _meta.lite 的信封改用身份键；live 全量终态更新能对上', () => {
    const [, update] = liteToolEnvelopes()
    const keys = replayEnvelopeKeys(update)
    // lite 信封只登记身份键：内容哈希被裁过，永不可能是判据。
    expect(keys).toHaveLength(1)
    expect(keys[0]).toContain('lite-id')

    const live = replayEventKeys({
      type: 'tool_call_update',
      toolCallUpdate: (fullToolEnvelopes()[1] as { params: { update: ToolCall } }).params.update,
    })
    // 内容键必然不等（快照那份被裁过），身份键必须能对上。
    expect(live[0]).not.toBe(keys[0])
    expect(live.some((k) => keys.includes(k))).toBe(true)
  })

  it('未投影的信封只登记内容键（与今天逐字一致）', () => {
    expect(replayEnvelopeKeys(fullToolEnvelopes()[1])).toHaveLength(1)
    expect(replayEnvelopeKeys(fullToolEnvelopes()[1])[0]).not.toContain('lite-id')
  })
})

/**
 * content 摘要块带原块的 `type`：`{type:'diff', omitted}` 若还当 diff 解析，
 * 会凭空画出一个 `@@ -1,1 +1,1 @@` 空 hunk，把「正文被裁过」这件事遮掉。
 */
describe('lite 摘要块不被当成真空态', () => {
  it('edit 的 diff 摘要块不解析成空 hunk，空态由 lite 标记说话', () => {
    const stubbed = {
      toolCallId: 'c2',
      kind: 'edit',
      status: 'completed',
      title: 'edit a.ts',
      rawInput: { path: 'a.ts' },
      content: [{ type: 'diff', omitted: 4096 }],
    } as ToolCall
    const d = extractToolDetail(stubbed, 'edit')
    expect((d as { lines: unknown[] }).lines).toEqual([])
    expect(detailIsEmpty(d)).toBe(true)
    expect(toolBodyOmitted(stubbed)).toBe(true)

    // 补回真实 Diff 块后照旧出 hunk（占位判定不能顺手把 diff 一起废掉）。
    const filled = { ...stubbed, content: [{ type: 'diff', oldText: 'a\n', newText: 'b\n' }] }
    const fd = extractToolDetail(filled as ToolCall, 'edit')
    expect((fd as { lines: unknown[] }).lines.length).toBeGreaterThan(0)
    expect(detailIsEmpty(fd)).toBe(false)
  })
})

describe('live 事件续写被裁的工具行', () => {
  const feed = (toolCallUpdate: Record<string, unknown>) =>
    useChatStore.getState().handleEvent({
      type: 'tool_call_update',
      toolCallUpdate,
    } as AcpEvent)

  /** lite 首页 + 一行被裁的工具（content 与 rawOutput.output 都是占位）。 */
  const loadLite = async () => {
    usePins.getState().setFePrefs({ liteReplay: true })
    vi.mocked(transport.loadSessionHistory).mockResolvedValue(litePage())
    await useChatStore.getState().loadHistory(SID, CWD)
    expect(toolEntryLitePending(toolEntry()!)).toBe(true)
  }

  it('live 带回正文：占位让位给正文，但账没结清（content 还裁着）', async () => {
    vi.mocked(transport.loadSessionHistory)
      .mockResolvedValueOnce(litePage())
      .mockResolvedValue(fullPage())
    await useChatStore.getState().loadHistory(SID, CWD)
    expect(toolEntryLitePending(toolEntry()!)).toBe(true)

    feed({
      toolCallId: 'c1',
      status: 'completed',
      rawOutput: { Bash: { output: 'live 终态', exit_code: 0 } },
    })

    const e = toolEntry()!
    expect((e.raw?.rawOutput as { Bash: { output: string } }).Bash.output).toBe('live 终态')
    // 有可见正文 → 占位不再盖上去。
    expect(toolEntryLitePending(e)).toBe(false)
    expect(toolBodyStillOwed(e.raw!)).toBe(false)
    // 但 content 那份仍裁着 → 不记 filled、liteOmitted 留着，补全照旧会跑。
    expect(e.liteState).toBeUndefined()
    expect(e.liteOmitted).toBe(1200)
    expect(toolEntryLiteOmitted(e)).toBe(true)

    fillAllLiteTurns()
    await new Promise((r) => setTimeout(r, 5))
    const f = toolEntry()!
    expect(f.liteState).toBe('filled')
    // liteOmitted 按设计不清零（它是"这一页裁过多少"的事实），账靠 liteState 结。
    expect(toolEntryLiteOmitted(f)).toBe(false)
    // content 从快照补回；live 那份 rawOutput 一个字没被动过。
    expect(f.raw?.content as unknown[]).toEqual([
      { type: 'content', content: { type: 'text', text: '$ ls -al' } },
    ])
    expect((f.raw?.rawOutput as { Bash: { output: string } }).Bash.output).toBe('live 终态')
    expect((f.raw?._meta as { lite?: unknown }).lite).toBeUndefined()
    // 只在 live 之后、补全之前：content 仍裁着 → 标记保留（渲染层据此把空
    // 正文报成「已省略」而不是假空态），但占位已经让位给正文。
    expect((e.raw?._meta as { lite?: { omitted?: number } }).lite?.omitted).toBeGreaterThan(0)
  })

  it('状态-only 的 live 更新不撤占位（正文仍然欠着）', async () => {
    await loadLite()

    feed({ toolCallId: 'c1', status: 'completed' })

    const e = toolEntry()!
    expect(e.liteState).toBeUndefined()
    expect(e.liteOmitted).toBe(1200)
    expect(toolEntryLitePending(e)).toBe(true)
  })

  it('展开触发补全时，迟到的历史快照覆盖不了 live 正文', async () => {
    await loadLite()
    feed({
      toolCallId: 'c1',
      status: 'completed',
      rawOutput: { Bash: { output: 'live 终态', exit_code: 0 } },
    })

    // 快照补全照旧会跑（content 那半还欠着），但 live 已有的载体不许被覆盖。
    vi.mocked(transport.loadSessionHistory).mockResolvedValue(
      fullPage({
        updates: [
          env(0, {
            sessionUpdate: 'user_message_chunk',
            content: { type: 'text', text: '跑一下' },
          }),
          env(1, {
            sessionUpdate: 'tool_call',
            toolCallId: 'c1',
            kind: 'execute',
            status: 'in_progress',
            title: 'ls -al',
            rawInput: { command: 'ls -al' },
          }),
          env(2, {
            sessionUpdate: 'tool_call_update',
            toolCallId: 'c1',
            status: 'completed',
            rawOutput: { Bash: { output: '历史快照里的旧终态', exit_code: 0 } },
          }),
        ],
      }),
    )
    useChatStore.getState().toggleTool(toolEntry()!.id)
    await new Promise((r) => setTimeout(r, 5))

    expect(fullCalls().length).toBeGreaterThan(0)
    const e = toolEntry()!
    expect((e.raw?.rawOutput as { Bash: { output: string } }).Bash.output).toBe('live 终态')
    expect(toolEntryLitePending(e)).toBe(false)
  })

  it('edit 行只有 content Diff 被裁：live 的 rawOutput 不顶掉欠着的正文', async () => {
    usePins.getState().setFePrefs({ liteReplay: true })
    // 后台补全失败（闸门已去掉，这一发一定会发出去）：让行停在 lite 形状上，
    // 用例只看 live 合并的行为。
    vi.mocked(transport.loadSessionHistory)
      .mockResolvedValueOnce({
        ...litePage(),
        updates: [
          env(1, {
            sessionUpdate: 'tool_call',
            toolCallId: 'c2',
            kind: 'edit',
            status: 'in_progress',
            title: 'edit a.ts',
            rawInput: { path: 'a.ts' },
            content: [{ type: 'diff', omitted: 4096 }],
            _meta: { lite: { omitted: 4096, fields: ['content'] } },
          }),
        ],
      })
      .mockRejectedValue(new Error('不该在本用例里补回正文'))
    await useChatStore.getState().loadHistory(SID, CWD)

    feed({ toolCallId: 'c2', status: 'completed', rawOutput: { ok: true } })

    // rawOutput 已是可显示的实体（不再"欠"）→ 占位让位；但 content 的 Diff
    // 块还裁着 → 不记 filled、liteOmitted 留着，补全候选仍含这一行，
    // 图标也仍然报数（欠账没结清）。
    const e = toolEntry()!
    expect(toolBodyStillOwed(e.raw!)).toBe(false)
    expect(toolEntryLitePending(e)).toBe(false)
    expect(e.liteState).toBeUndefined()
    expect(toolEntryLiteOmitted(e)).toBe(true)
    expect(liteFillSummary(useChatStore.getState())).toBe('1.0.0')
  })
})

describe('极致 lite：合成窗口与 thought 补全', () => {
  it('collectLiteTurnJobs 按欠正文行的 [msgSeq, msgSeqEnd] 还原补全区间', () => {
    const tool: ScrollEntry = {
      id: 'c1',
      kind: 'tool',
      title: 'grep',
      verb: 'Searched',
      kindName: 'search',
      status: 'completed',
      toolCallId: 'c1',
      msgSeq: 11,
      msgSeqEnd: 14,
      liteOmitted: 900,
      raw: {
        toolCallId: 'c1',
        kind: 'search',
        status: 'completed',
        rawOutput: { match_count: 2 },
        _meta: { lite: { omitted: 900, msgSeqEnd: 14 } },
      } as unknown as ToolCall,
    }
    const jobs = collectLiteTurnJobs(
      [{ id: 'u1', kind: 'user', text: 'q', msgSeq: 10 }, tool],
      SID,
      CWD,
    )
    expect(jobs).toHaveLength(1)
    expect(jobs[0]!.win).toEqual({ offset: 11, limit: 4 })
    expect(jobs[0]!.entryIds).toEqual(['c1'])
  })

  it('extractThoughtRuns 把连续 thought chunk 拼成一段', () => {
    const updates = [
      env(1, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '甲' } }),
      env(2, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '乙' } }),
      env(3, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '答' } }),
    ]
    expect(extractThoughtRuns(updates)).toEqual([{ msgSeq: 1, msgSeqEnd: 2, text: '甲乙' }])
  })

  it('同一长回合的相邻思考按 item 分行，缺失或倒序的时间不显示耗时', async () => {
    const thought = (seq: number, timing: object) => env(seq, {
      sessionUpdate: 'agent_thought_chunk', content: '段' + seq,
      _meta: { streamStartMs: T0 - 4_433_653, ...timing },
    })
    const first = { thoughtId: 'a', thoughtStartMs: 1797531686621, thoughtEndMs: 1797531686623 }
    const updates = [
      env(0, { sessionUpdate: 'user_message_chunk', content: '问' }),
      thought(1, first), thought(2, first),
      thought(3, { thoughtId: 'b', thoughtStartMs: 1797531809992, thoughtEndMs: 1797531809997 }),
      thought(4, { thoughtId: 'c', thoughtEndMs: 1797532064686 }),
      thought(5, { thoughtId: 'd', thoughtStartMs: 2000, thoughtEndMs: 1000 }),
      thought(6, {}),
      env(7, { sessionUpdate: 'turn_completed', stop_reason: 'end_turn' }),
    ]
    vi.mocked(transport.loadSessionHistory).mockResolvedValue({ updates, promptStarts: [0], totalCount: updates.length })
    await useChatStore.getState().loadHistory(SID, CWD)
    const rows = useChatStore.getState().entries.filter(e => e.kind === 'thought')
    expect(rows.map(e => [e.text, e.elapsed])).toEqual([
      ['段1段2', '2ms'], ['段3', '5ms'], ['段4', undefined], ['段5', undefined], ['段6', undefined],
    ])
    expect(extractThoughtRuns(updates).map(r => r.text)).toEqual(rows.map(e => e.text))
  })

  it('实时结束事件在帧合并前到达，保留全部正文并按单段时间收口', () => {
    const send = useChatStore.getState().handleEvent
    const base = { type: 'thought' as const, thoughtId: 'a', streamStartMs: T0, thoughtStartMs: T0 + 50000 }
    send({ ...base, text: '先' })
    send({ ...base, text: '想' })
    send({ ...base, text: '', thoughtEndMs: T0 + 52300 })
    expect(useChatStore.getState().entries.filter(e => e.kind === 'thought')).toMatchObject([
      { text: '先想', elapsed: '2.3s', streaming: false },
    ])
  })

  it('合成 thought 信封回放成一行，展开时按 msgSeqEnd 拉 full', async () => {
    const thoughtLite = env(1, {
      sessionUpdate: 'agent_thought_chunk',
      content: { type: 'text', omitted: 1700 },
      _meta: { lite: { omitted: 1700, msgSeqEnd: 3 } },
    })
    vi.mocked(transport.loadSessionHistory)
      .mockResolvedValueOnce({
        updates: [
          env(0, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '问' } }),
          thoughtLite,
          env(4, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '答' } }),
        ],
        promptStarts: [0],
        totalCount: 5,
        projected: 'lite',
      })
      .mockResolvedValue({
        updates: [
          env(0, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '问' } }),
          env(1, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '先想' } }),
          env(2, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '再想' } }),
          env(3, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '然后' } }),
          env(4, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '答' } }),
        ],
        promptStarts: [0],
        totalCount: 5,
      })
    usePins.getState().setFePrefs({ liteReplay: true })
    await useChatStore.getState().loadHistory(SID, CWD)
    const th = useChatStore.getState().entries.find((e) => e.kind === 'thought')
    expect(th).toBeTruthy()
    expect(thoughtEntryNeedsFill(th!)).toBe(true)
    expect(th!.msgSeq).toBe(1)
    expect(th!.msgSeqEnd).toBe(3)

    await useChatStore.getState().fillToolEntryDetail(th!.id)
    const filled = useChatStore.getState().entries.find((e) => e.kind === 'thought')
    expect(filled?.liteState).toBe('filled')
    expect(filled?.text).toBe('先想再想然后')
  })

  it('真实形状：单 chunk 思考 stub（lite 无 msgSeqEnd）也能补回全文', async () => {
    // 8765 实盘：grok 每段思考 = 一条 agent_thought_chunk，lite 把它裁成
    // {type,omitted} 且不打 msgSeqEnd（单条无需合成）。FE 窗口退化成
    // [msgSeq,msgSeq]，但只要该条 full 原样回正文就该补全。
    const realText =
      '**Analyzing WorkspaceBar Requirements**\n\nThe user requests the unfinished task list. ' +
      'Let me inspect the store…\nline3\nline4\nline5\nline6'
    const liteThought = env(1, {
      sessionUpdate: 'agent_thought_chunk',
      content: { type: 'text', omitted: 496 },
      _meta: { lite: { omitted: 496 } },
    })
    vi.mocked(transport.loadSessionHistory)
      .mockResolvedValueOnce({
        updates: [
          env(0, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '问' } }),
          liteThought,
          env(2, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '答' } }),
        ],
        promptStarts: [0],
        totalCount: 3,
        projected: 'lite',
      } as never)
      .mockResolvedValue({
        updates: [
          env(0, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '问' } }),
          env(1, {
            sessionUpdate: 'agent_thought_chunk',
            content: { type: 'text', text: realText },
          }),
          env(2, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '答' } }),
        ],
        promptStarts: [0],
        totalCount: 3,
      } as never)
    usePins.getState().setFePrefs({ liteReplay: true })
    await useChatStore.getState().loadHistory(SID, CWD)
    const th = useChatStore.getState().entries.find((e) => e.kind === 'thought') as Extract<
      ScrollEntry,
      { kind: 'thought' }
    >
    expect(th).toBeTruthy()
    // 后台整窗补全（当前轮 idle 期）应把它填回。
    fillAllLiteTurns()
    await new Promise((r) => setTimeout(r, 5))
    const filled = useChatStore.getState().entries.find((e) => e.kind === 'thought') as Extract<
      ScrollEntry,
      { kind: 'thought' }
    >
    expect(filled.liteState).toBe('filled')
    expect(filled.text).toBe(realText)
  })

  it('长多行思考（50 chunk 合成一行）补全取回全文', async () => {
    const N = 50
    const chunks: string[] = []
    for (let i = 0; i < N; i++) chunks.push(`line${i}\n`)
    const fullThoughtEnvs = chunks.map((c, i) =>
      env(i + 1, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: c } }),
    )
    const liteThought = env(1, {
      sessionUpdate: 'agent_thought_chunk',
      content: { type: 'text', omitted: 5000 },
      _meta: { lite: { omitted: 5000, msgSeqEnd: N } },
    })
    vi.mocked(transport.loadSessionHistory)
      .mockResolvedValueOnce({
        updates: [
          env(0, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '问' } }),
          liteThought,
          env(N + 1, {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: '答' },
          }),
        ],
        promptStarts: [0],
        totalCount: N + 2,
        projected: 'lite',
      })
      .mockResolvedValue({
        updates: [
          env(0, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '问' } }),
          ...fullThoughtEnvs,
          env(N + 1, {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: '答' },
          }),
        ],
        promptStarts: [0],
        totalCount: N + 2,
      })
    usePins.getState().setFePrefs({ liteReplay: true })
    await useChatStore.getState().loadHistory(SID, CWD)
    const th = useChatStore.getState().entries.find((e) => e.kind === 'thought')!
    expect(th.msgSeq).toBe(1)
    expect(th.msgSeqEnd).toBe(N)
    await useChatStore.getState().fillToolEntryDetail(th.id)
    const filled = useChatStore.getState().entries.find((e) => e.kind === 'thought')!
    expect(filled.text).toBe(chunks.join(''))
    expect(filled.text!.split('\n').length).toBeGreaterThan(40)
  })

  it('一轮里两段思考（think→tool→think）各自补全', async () => {
    const liteUpdates = [
      env(0, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '问' } }),
      env(1, {
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', omitted: 20 },
        _meta: { lite: { omitted: 20, msgSeqEnd: 2 } },
      }),
      env(3, {
        sessionUpdate: 'tool_call',
        toolCallId: 'c1',
        kind: 'execute',
        status: 'completed',
        rawOutput: { Bash: { output: { omitted: 30 }, exit_code: 0 } },
        _meta: { lite: { omitted: 30, fields: ['rawOutput.output'] } },
      }),
      env(4, {
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', omitted: 20 },
        _meta: { lite: { omitted: 20, msgSeqEnd: 5 } },
      }),
      env(6, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '答' } }),
    ]
    const fullUpdates = [
      env(0, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '问' } }),
      env(1, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '第一段A' } }),
      env(2, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '第一段B' } }),
      env(3, {
        sessionUpdate: 'tool_call',
        toolCallId: 'c1',
        kind: 'execute',
        status: 'completed',
        rawOutput: { Bash: { output: 'ran', exit_code: 0 } },
      }),
      env(4, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '第二段A' } }),
      env(5, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '第二段B' } }),
      env(6, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '答' } }),
    ]
    usePins.getState().setFePrefs({ liteReplay: true })
    const load = vi
      .mocked(transport.loadSessionHistory)
      .mockResolvedValueOnce({
        updates: liteUpdates,
        promptStarts: [0],
        totalCount: 7,
        projected: 'lite',
      } as never)
      .mockResolvedValue({
        updates: fullUpdates,
        promptStarts: [0],
        totalCount: 7,
      } as never)
    await useChatStore.getState().loadHistory(SID, CWD)
    const thoughts = () =>
      useChatStore
        .getState()
        .entries.filter((e) => e.kind === 'thought') as Extract<ScrollEntry, { kind: 'thought' }>[]
    expect(thoughts()).toHaveLength(2)
    // 两段都走后台整窗补全（当前轮）。
    await new Promise((r) => setTimeout(r, 5))
    fillAllLiteTurns()
    await new Promise((r) => setTimeout(r, 10))
    const [a, b] = thoughts()
    expect(a.text).toBe('第一段A第一段B')
    expect(b.text).toBe('第二段A第二段B')
    expect(load.mock.calls.length).toBeGreaterThan(1)
  })

  it('一段思考被 usage_update 打断成两条 chunk 但并入同一行：补全要取回全部片段', async () => {
    // host 只在「连续 agent_thought_chunk」间合成，usage_update 打断 → 不合成，
    // 留两条各自 {omitted} 的 stub。FE 侧 usage 不收口思考，两条 chunk 并进同
    // 一条 thought 条目（msgSeq=1、msgSeqEnd=3）。补全窗口 [1,3] 里 extractThoughtRuns
    // 会得到两段 run，回填必须拼全，不能只取第一段（否则展开只剩开头几行）。
    const fullA = '第一段思考：先看代码结构'
    const fullB = '第二段思考：再定改动点'
    usePins.getState().setFePrefs({ liteReplay: true })
    vi.mocked(transport.loadSessionHistory)
      .mockResolvedValueOnce({
        updates: [
          env(0, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '问' } }),
          env(1, {
            sessionUpdate: 'agent_thought_chunk',
            content: { type: 'text', omitted: 90 },
            _meta: { lite: { omitted: 90 } },
          }),
          env(2, { sessionUpdate: 'usage_update', used: 120, size: 200 }),
          env(3, {
            sessionUpdate: 'agent_thought_chunk',
            content: { type: 'text', omitted: 80 },
            _meta: { lite: { omitted: 80 } },
          }),
          env(4, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '答' } }),
        ],
        promptStarts: [0],
        totalCount: 5,
        projected: 'lite',
      } as never)
      .mockResolvedValue({
        updates: [
          env(0, { sessionUpdate: 'user_message_chunk', content: { type: 'text', text: '问' } }),
          env(1, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: fullA } }),
          env(2, { sessionUpdate: 'usage_update', used: 120, size: 200 }),
          env(3, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: fullB } }),
          env(4, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '答' } }),
        ],
        promptStarts: [0],
        totalCount: 5,
      } as never)
    await useChatStore.getState().loadHistory(SID, CWD)
    const thoughts = () =>
      useChatStore
        .getState()
        .entries.filter((e) => e.kind === 'thought') as Extract<ScrollEntry, { kind: 'thought' }>[]
    // usage 不打断思考流：两条 chunk 应并成一条。
    expect(thoughts()).toHaveLength(1)
    const th = thoughts()[0]
    expect(th.msgSeq).toBe(1)
    expect(th.msgSeqEnd).toBe(3)
    fillAllLiteTurns()
    await new Promise((r) => setTimeout(r, 8))
    const filled = thoughts()[0]
    expect(filled.liteState).toBe('filled')
    expect(filled.text).toBe(fullA + fullB)
  })
})

/**
 * 子代理迷你时间线（BlockViewer 的 SubagentTimeline）的上滑分页游标。
 *
 * 游标不能用 `totalCount - 本页条数` 反推：lite 投影会把同 toolCallId 的
 * tool_call/update、连续 thought 并成一封，本页条数因此远小于窗口宽度
 * （真实会话实测 100 条只剩 60 条）。反推的起点会落在窗口中间，下一次
 * 上滑的窗口与已加载区重叠 → 同一批内容重复上屏（用户看到整段 prompt
 * 与同组 Run 行出现两遍）。
 */
describe('子代理迷你时间线的上滑分页游标', () => {
  const CHILD = 'child-1'
  /**
   * 一段窗口在宿主 lite 投影后的返回形状：窗口宽 `width`，其中 `pairs`
   * 个「tool_call + tool_call_update」对被并成一封，其余是独立信封。
   * 返回条数因此少于窗口宽度——这正是 `totalCount - 条数` 反推会失准
   * 的原因（真实会话实测 100 条窗口只剩 60 条）。
   */
  function coalescedPage(start: number, width: number, pairs: number): unknown[] {
    const updates: unknown[] = []
    let seq = start
    for (let i = 0; i < pairs && seq < start + width; i++) {
      updates.push(
        env(seq, {
          sessionUpdate: 'tool_call',
          toolCallId: `c${start}-${i}`,
          title: `run ${i}`,
          status: 'completed',
          _meta: { lite: { omitted: 10 } },
        }),
      )
      // 同 toolCallId 的 update 被 host 并进上一封（msgSeq 跳过一位）。
      seq += 2
    }
    for (; seq < start + width; seq++) {
      updates.push(
        env(seq, {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'x' },
        }),
      )
    }
    return updates
  }

  it('首拉 lite 页：游标按最老信封 msgSeq，不按本页条数反推', async () => {
    const updates = [
      env(0, {
        sessionUpdate: 'user_message_chunk',
        content: { type: 'text', text: '审一下' },
      }),
      ...coalescedPage(1, 99, 12),
    ]
    // 窗口 [0, 100) 被投影成 88 封（12 对合并，每对少一封）。
    expect(updates).toHaveLength(100 - 12)
    vi.mocked(transport.loadSessionHistory).mockResolvedValueOnce({
      updates,
      promptStarts: [0],
      totalCount: 200,
      hasMore: true,
      projected: 'lite',
    } as SessionHistoryPage)
    useChatStore.setState({
      subagentViews: { [CHILD]: { items: [], fetchState: 'idle' } },
    })

    await useChatStore.getState().fetchSubagentView(CHILD)

    const view = useChatStore.getState().subagentViews[CHILD]
    // 本页覆盖 [0, 100)：最老信封是 msgSeq 0。反推会得到 200-88=112。
    expect(view?.loadedStart).toBe(0)
  })

  it('上滑翻页与本页严格相接：绝不请求已加载过的区间', async () => {
    // 最新一页 = 窗口 [100, 200)，同样被投影压缩。
    vi.mocked(transport.loadSessionHistory)
      .mockResolvedValueOnce({
        updates: coalescedPage(100, 100, 12),
        promptStarts: [0],
        totalCount: 200,
        hasMore: true,
        projected: 'lite',
      } as SessionHistoryPage)
      .mockResolvedValueOnce({
        updates: [
          env(0, {
            sessionUpdate: 'user_message_chunk',
            content: { type: 'text', text: '审一下' },
          }),
          ...coalescedPage(1, 99, 12),
        ],
        promptStarts: [0],
        totalCount: 200,
        hasMore: false,
        projected: 'lite',
      } as SessionHistoryPage)
    useChatStore.setState({
      subagentViews: { [CHILD]: { items: [], fetchState: 'idle' } },
    })
    const load = vi.mocked(transport.loadSessionHistory)

    await useChatStore.getState().fetchSubagentView(CHILD)
    expect(useChatStore.getState().subagentViews[CHILD]?.loadedStart).toBe(100)

    await useChatStore.getState().loadMoreSubagentView(CHILD)

    // 窗口必须是 [0, 100)，与已加载的 [100, 200) 相接。反推游标会得到
    // 200-88=112，进而请求 [12, 112)——与已加载区重叠 88 行，同一批内容
    // 再走一遍 subagentViewAppend，时间线上就是整段重复。
    expect(load).toHaveBeenLastCalledWith(CHILD, CWD, {
      offset: 0,
      limit: 100,
      detail: 'lite',
    })
    expect(useChatStore.getState().subagentViews[CHILD]?.loadedStart).toBe(0)
  })

  it('整页无 msgSeq（透传回退）：游标按请求窗口，不按返回条数', async () => {
    // host 按父会话 cwd 找不到子代理会话文件时会把请求转给 agent，响应
    // 不带 msgSeq；host 出口仍做 lite 投影。本页窗口是首拉的尾部窗口
    // [100, 200)，投影后只剩 88 条——按条数反推会得到 112，下一次上滑的
    // 窗口 [12, 112) 与已加载区重叠 88 行。
    const updates = coalescedPage(0, 100, 12).map((u) => {
      const { msgSeq: _drop, ...rest } = u as { msgSeq?: number }
      return rest
    })
    vi.mocked(transport.loadSessionHistory)
      .mockResolvedValueOnce({
        updates,
        promptStarts: [0],
        totalCount: 200,
        hasMore: true,
        projected: 'lite',
      } as SessionHistoryPage)
      .mockResolvedValueOnce({
        updates: updates.slice(0, 20),
        promptStarts: [0],
        totalCount: 200,
        hasMore: false,
        projected: 'lite',
      } as SessionHistoryPage)
    useChatStore.setState({
      subagentViews: { [CHILD]: { items: [], fetchState: 'idle' } },
    })
    const load = vi.mocked(transport.loadSessionHistory)

    await useChatStore.getState().fetchSubagentView(CHILD)
    expect(useChatStore.getState().subagentViews[CHILD]?.loadedStart).toBe(100)

    await useChatStore.getState().loadMoreSubagentView(CHILD)

    // 窗口必须是 [0, 100)，与已加载的 [100, 200) 相接不重叠。
    expect(load).toHaveBeenLastCalledWith(CHILD, CWD, {
      offset: 0,
      limit: 100,
      detail: 'lite',
    })
  })

  it('跨页工具调用：tool_call 在旧页、update 在新页 → 只留一行', async () => {
    const CHILD2 = 'child-2'
    // 最新一页 [100, 200)：页首是落在边界另一侧那次调用的 update。
    const own = (raw: unknown): unknown => {
      const e = raw as { params?: { sessionId?: string } }
      if (e.params) e.params.sessionId = 'child-2'
      return e
    }
    const tail: unknown[] = [
      own(
        env(100, {
          sessionUpdate: 'tool_call_update',
          toolCallId: 'split',
          status: 'completed',
          _meta: { lite: { omitted: 10 } },
        }),
      ),
    ]
    for (let seq = 101; seq < 200; seq++) {
      tail.push(
        own(
          env(seq, {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'x' },
          }),
        ),
      )
    }
    // 旧页 [0, 100)：页尾是同一个 toolCallId 的 tool_call。
    const head: unknown[] = []
    for (let seq = 0; seq < 99; seq++) {
      head.push(
        own(
          env(seq, {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: 'y' },
          }),
        ),
      )
    }
    head.push(
      own(
        env(99, {
          sessionUpdate: 'tool_call',
          toolCallId: 'split',
          title: 'Read `a.ts`',
          status: 'in_progress',
          rawInput: { path: 'a.ts' },
          _meta: { lite: { omitted: 10 } },
        }),
      ),
    )
    vi.mocked(transport.loadSessionHistory)
      .mockResolvedValueOnce({
        updates: tail,
        promptStarts: [0],
        totalCount: 200,
        hasMore: true,
        projected: 'lite',
      } as SessionHistoryPage)
      .mockResolvedValueOnce({
        updates: head,
        promptStarts: [0],
        totalCount: 200,
        hasMore: false,
        projected: 'lite',
      } as SessionHistoryPage)
    useChatStore.setState({
      subagentViews: { [CHILD2]: { items: [], fetchState: 'idle' } },
    })

    await useChatStore.getState().fetchSubagentView(CHILD2)
    await useChatStore.getState().loadMoreSubagentView(CHILD2)

    const rows = (useChatStore.getState().subagentViews[CHILD2]?.items ?? []).filter(
      (e): e is Extract<ScrollEntry, { kind: 'tool' }> =>
        e.kind === 'tool' && e.toolCallId === 'split',
    )
    expect(rows).toHaveLength(1)
    // 标题取旧页 tool_call 的，状态取新页 update 的。
    expect(rows[0]?.title).toContain('a.ts')
    expect(rows[0]?.status).toBe('completed')
  })
})

/**
 * 子代理迷你视图的补全坐标：host lite 页把同 toolCallId 的 tool_call/update
 * 合成一封，正文留在被合成掉的尾部信封里。窗口右端取幸存信封
 * `_meta.lite.msgSeqEnd`；只取信封自身的 msgSeq 会算出单条窗口，展开装不上
 * 正文——用户看到的就是「工具输出加载失败 · N KB [重试]」。
 */
describe('子代理迷你视图：合成信封的补全窗口', () => {
  const CHILD = 'child-synth'

  beforeEach(() => {
    usePins.getState().setFePrefs({ liteReplay: true })
  })

  /** 信封的 params.sessionId 必须是子会话：错配包络会被 fetchSubagentView 丢弃。 */
  const childEnv = (msgSeq: number, update: Record<string, unknown>) => {
    const e = env(msgSeq, update) as {
      params: { sessionId: string; update: Record<string, unknown>; _meta: object }
      [k: string]: unknown
    }
    return { ...e, params: { ...e.params, sessionId: CHILD } }
  }

  it('工具行按 [msgSeq, msgSeqEnd] 拉 full，正文填回迷你视图', async () => {
    const lite = [
      childEnv(10, {
        sessionUpdate: 'user_message_chunk',
        content: { type: 'text', text: '审一下' },
      }),
      childEnv(11, {
        sessionUpdate: 'tool_call',
        toolCallId: 'c-synth',
        kind: 'read_file',
        status: 'in_progress',
        title: 'Read a.ts',
        rawInput: { file_path: 'a.ts' },
        content: [{ type: 'content', omitted: 4000 }],
        _meta: { lite: { omitted: 4000, msgSeqEnd: 14 } },
      }),
    ]
    const full = [
      childEnv(11, {
        sessionUpdate: 'tool_call',
        toolCallId: 'c-synth',
        kind: 'read_file',
        status: 'in_progress',
        title: 'Read a.ts',
        rawInput: { file_path: 'a.ts' },
      }),
      childEnv(12, { sessionUpdate: 'tool_call_update', toolCallId: 'c-synth', status: 'completed' }),
      childEnv(13, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'c-synth',
        content: [{ type: 'content', content: { type: 'text', text: 'const a = 1' } }],
      }),
      childEnv(14, {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'c-synth',
        rawOutput: { type: 'ReadFile', output: { FileContent: { content: 'const a = 1' } } },
      }),
    ]
    vi.mocked(transport.loadSessionHistory)
      .mockResolvedValueOnce({
        updates: lite,
        totalCount: 15,
        hasMore: false,
        projected: 'lite',
      } as SessionHistoryPage)
      .mockResolvedValueOnce({
        updates: full,
        totalCount: 15,
        hasMore: false,
      } as SessionHistoryPage)
    useChatStore.setState({
      subagentViews: { [CHILD]: { items: [], fetchState: 'idle' } },
    })

    await useChatStore.getState().fetchSubagentView(CHILD)
    const child = useChatStore.getState().subagentViews[CHILD]
    const row = child?.items.find((e) => e.kind === 'tool')
    if (!row || row.kind !== 'tool') throw new Error('expected tool row')
    expect(row.msgSeq).toBe(11)
    expect(row.msgSeqEnd).toBe(14)
    expect(toolEntryNeedsFill(row)).toBe(true)

    await useChatStore.getState().fillToolEntryDetail(row.id)

    // 窗口必须覆盖被合成掉的尾部（14），单条 11 里没有任何正文。
    expect(vi.mocked(transport.loadSessionHistory)).toHaveBeenLastCalledWith(CHILD, CWD, {
      offset: 11,
      limit: 4,
      detail: 'full',
    })
    const filled = useChatStore
      .getState()
      .subagentViews[CHILD]?.items.find((e) => e.kind === 'tool')
    if (!filled || filled.kind !== 'tool') throw new Error('expected tool row')
    expect(filled.liteState).toBe('filled')
    expect(JSON.stringify(filled.raw?.rawOutput)).toContain('const a = 1')
    // 零结构变化：仍是同一条行。
    expect(filled.id).toBe(row.id)
  })

  it('思考行同样带坐标：展开时按合成窗口补回正文', async () => {
    const lite = [
      childEnv(20, {
        sessionUpdate: 'user_message_chunk',
        content: { type: 'text', text: '审一下' },
      }),
      childEnv(21, {
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', omitted: 900 },
        _meta: { lite: { omitted: 900, msgSeqEnd: 23 } },
      }),
    ]
    const full = [
      childEnv(21, {
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', text: '先看 ' },
      }),
      childEnv(22, {
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', text: '再看 ' },
      }),
      childEnv(23, {
        sessionUpdate: 'agent_thought_chunk',
        content: { type: 'text', text: '再定' },
      }),
    ]
    vi.mocked(transport.loadSessionHistory)
      .mockResolvedValueOnce({
        updates: lite,
        totalCount: 24,
        hasMore: false,
        projected: 'lite',
      } as SessionHistoryPage)
      .mockResolvedValueOnce({
        updates: full,
        totalCount: 24,
        hasMore: false,
      } as SessionHistoryPage)
    useChatStore.setState({
      subagentViews: { [CHILD]: { items: [], fetchState: 'idle' } },
    })

    await useChatStore.getState().fetchSubagentView(CHILD)
    const child = useChatStore.getState().subagentViews[CHILD]
    const row = child?.items.find((e) => e.kind === 'thought')
    if (!row || row.kind !== 'thought') throw new Error('expected thought row')
    expect(row.msgSeq).toBe(21)
    expect(row.msgSeqEnd).toBe(23)
    expect(thoughtEntryNeedsFill(row)).toBe(true)

    await useChatStore.getState().fillToolEntryDetail(row.id)

    expect(vi.mocked(transport.loadSessionHistory)).toHaveBeenLastCalledWith(CHILD, CWD, {
      offset: 21,
      limit: 3,
      detail: 'full',
    })
    const filled = useChatStore
      .getState()
      .subagentViews[CHILD]?.items.find((e) => e.kind === 'thought')
    if (!filled || filled.kind !== 'thought') throw new Error('expected thought row')
    expect(filled.liteState).toBe('filled')
    expect(filled.text).toBe('先看 再看 再定')
  })

  it('extractThoughtRuns 无 thoughtId 时按 streamStartMs 切分相邻思考', () => {
    const updates = [
      env(1, { sessionUpdate: 'agent_thought_chunk', content: '流1甲', _meta: { streamStartMs: 1000 } }),
      env(2, { sessionUpdate: 'agent_thought_chunk', content: '流1乙', _meta: { streamStartMs: 1000 } }),
      env(3, { sessionUpdate: 'agent_thought_chunk', content: '流2', _meta: { streamStartMs: 5000 } }),
    ]
    expect(extractThoughtRuns(updates)).toEqual([
      { msgSeq: 1, msgSeqEnd: 2, text: '流1甲流1乙' },
      { msgSeq: 3, msgSeqEnd: 3, text: '流2' },
    ])
  })
})
