// @vitest-environment node
import { connectedRuntime } from '../../test/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { transport } from '../../api/client'
import { useChatStore } from '../chat'
import { loadHistoryWithTaskProbe } from './loadHistory'
import { handleTaskBackgrounded, handleTaskCompleted } from './tasks'


vi.mock('../../api/client', () => ({
  transport: {
    loadSessionHistory: vi.fn(),
    sessionActivity: vi.fn(),
    goalStatus: vi.fn().mockResolvedValue({ goal: null }),
    queueStatus: vi.fn().mockResolvedValue({ queue: [] }),
    onEvent: vi.fn(() => () => {}),
    getConnectionMode: vi.fn(() => 'local'),
    connect: vi.fn(),
    disconnect: vi.fn(),
  },
}))

const SID = 's1'
const CWD = '/w'
const T = 1_700_000_001_500

const source = <Item>(items: Item[]) => ({ state: 'ok' as const, at: T, complete: true, items })
const activity = { sessionId: SID, runtimeId: 'example', tasks: source([]), probe: source([]), subagents: source([]), detached: [] }

const envelope = (sessionUpdate: string, content: unknown) => ({
  timestamp: Math.floor(T / 1000),
  method: 'session/update',
  params: {
    sessionId: SID,
    update: { sessionUpdate, content },
    _meta: { agentTimestampMs: T, turnStartMs: T - 1000 },
  },
})

const snapshot = () => ({
  updates: [
    envelope('user_message_chunk', { type: 'text', text: '问题' }),
    envelope('agent_message_chunk', { type: 'text', text: '回答' }),
  ],
  promptStarts: [0],
  totalCount: 2,
  hasMore: false,
})

const taskUpdate = (sessionUpdate: string, fields: Record<string, unknown>) => ({
  method: '_x.ai/session/update',
  params: { sessionId: SID, update: { sessionUpdate, ...fields } },
})

const get = () => useChatStore.getState()

beforeEach(() => {
  vi.clearAllMocks()
  get().stopTopTaskPolling()
  useChatStore.setState({
    sessions: [], historySessionId: undefined, historyCwd: undefined, activityFinished: undefined,
    sessionId: SID, ...connectedRuntime('example', { taskList: true, subagentList: true, taskProbe: true }),
    cwd: CWD,
    entries: [],
    pending: [],
    topTasks: [],
    detachedTasks: [],
    detachedHintKey: null,
    historyLoading: false,
    historyLoadError: undefined,
  })
  vi.mocked(transport.loadSessionHistory).mockResolvedValue(snapshot() as never)
  vi.mocked(transport.sessionActivity).mockResolvedValue(activity)
})

afterEach(() => {
  get().stopTopTaskPolling()
  vi.useRealTimers()
})

describe('loadHistoryWithTaskProbe', () => {
  it('按完成事件所在回合合并 Codex 命令，跨回合任务保留独立结果', async () => {
    const command = (toolCallId: string) => ({ method: 'session/update', params: { sessionId: SID,
      update: { sessionUpdate: 'tool_call', toolCallId, runtimeId: 'codex', taskFold: true, kind: 'execute', title: 'build', status: 'completed' },
    } })
    const quick = { taskId: 'p1', toolCallId: 'one', command: 'build' }
    const long = { taskId: 'p2', toolCallId: 'two', command: 'build' }
    const updates = [snapshot().updates[0], command('one'), command('two'),
      taskUpdate('task_backgrounded', quick), taskUpdate('task_backgrounded', long),
      taskUpdate('task_completed', { ...quick, output: 'short log' }),
      snapshot().updates[0], taskUpdate('task_completed', { ...long, failed: true, output: 'long log' })]
    vi.mocked(transport.loadSessionHistory).mockResolvedValueOnce({ ...snapshot(), updates, totalCount: updates.length })
    await loadHistoryWithTaskProbe(get, SID, CWD)
    expect(get().entries).toMatchObject([
      { kind: 'user' },
      { kind: 'tool', toolCallId: 'one', raw: { content: [{ content: { text: 'short log' } }] } },
      { kind: 'tool', toolCallId: 'two' },
      { kind: 'bg_task', taskId: 'p2', status: 'failed', output: 'long log' },
      { kind: 'user' },
    ])
  })

  it('回放同一任务只占开始位置，保留监控日志和失败状态，不合并同命令的不同任务', async () => {
    const updates = [
      snapshot().updates[0],
      taskUpdate('task_backgrounded', { task_id: 'first', command: 'watch', monitor_description: '监控' }),
      taskUpdate('monitor_event', { task_id: 'first', event_text: '完整日志' }),
      taskUpdate('task_backgrounded', { taskId: 'second', command: 'watch' }),
      taskUpdate('task_completed', { taskSnapshot: { taskId: 'first', exitCode: 1, output: '志' } }),
      taskUpdate('task_completed', { task_id: 'first' }),
      taskUpdate('task_completed', { task_id: 'second', output: 'ok' }),
    ]
    vi.mocked(transport.loadSessionHistory).mockResolvedValueOnce({ ...snapshot(), updates, totalCount: updates.length })
    await loadHistoryWithTaskProbe(get, SID, CWD)
    const rows = get().entries.filter(entry => entry.kind === 'bg_task')
    expect(rows).toMatchObject([
      { taskId: 'first', title: '监控', command: 'watch', isMonitor: true, status: 'failed', output: '完整日志', running: false },
      { taskId: 'second', status: 'completed', output: 'ok', running: false },
    ])
    expect(get().bgTaskIndex).toEqual({})
    get().openViewer(rows[0].id)
    expect(get().viewerTask).toMatchObject({ completed: true, failed: true, output: '完整日志' })
    get().openViewer(rows[1].id)
    expect(get().viewerTask).toMatchObject({ completed: true, failed: false, output: 'ok' })
  })

  it('先看到完成，再加载更早的开始：移回开始位置但保留已显示的行 ID 和最终输出', async () => {
    const page = { promptStarts: [0, 2], totalCount: 4 }
    const user = snapshot().updates[0]
    vi.mocked(transport.loadSessionHistory)
      .mockResolvedValueOnce({ ...page, updates: [user, taskUpdate('task_completed', { taskId: 'job', output: 'ok' })] })
      .mockResolvedValueOnce({ ...page, updates: [user, taskUpdate('task_backgrounded', { taskId: 'job', command: 'build' })] })
    await loadHistoryWithTaskProbe(get, SID, CWD)
    const anchor = get().entries.find(entry => entry.kind === 'bg_task')!.id
    await get().loadMoreHistory(anchor)
    expect(get().entries).toMatchObject([
      { kind: 'user' },
      { kind: 'bg_task', id: anchor, status: 'completed', command: 'build', output: 'ok', running: false },
      { kind: 'user' },
    ])
  })

  it.each([false, true])('历史开始后收到实时完成只更新原行（重发开始：%s）', async resend => {
    const task = { taskId: 'job', command: 'build' }
    const updates = [snapshot().updates[0], taskUpdate('task_backgrounded', task)]
    vi.mocked(transport.loadSessionHistory).mockResolvedValueOnce({ ...snapshot(), updates })
    await loadHistoryWithTaskProbe(get, SID, CWD)
    const original = get().entries.find(entry => entry.kind === 'bg_task')!
    if (resend) handleTaskBackgrounded(get, useChatStore.setState, task)
    handleTaskCompleted(get, useChatStore.setState, { ...task, output: 'built' })
    expect(get().entries.filter(entry => entry.kind === 'bg_task')).toMatchObject([
      { id: original.id, status: 'completed', output: 'built', running: false },
    ])
  })

  it('探活与快照同时发出，回放严格等探活落地', async () => {
    let settleProbe!: () => void
    const probeP = new Promise<void>((r) => (settleProbe = r))
    vi.mocked(transport.sessionActivity).mockReturnValue(probeP as never)

    const p = loadHistoryWithTaskProbe(get, SID, CWD)
    // 宏任务边界：快照 fetch 的 mock 早已 resolve，回放链若无门控必然已跑完
    await new Promise((r) => setTimeout(r, 0))
    expect(transport.loadSessionHistory).toHaveBeenCalledTimes(1)
    expect(useChatStore.getState().entries).toHaveLength(0)

    settleProbe()
    await p
    expect(useChatStore.getState().entries.length).toBeGreaterThan(0)
  })

  it('探活卡住不拖死首帧：到 800ms 上限照常回放', async () => {
    vi.useFakeTimers()
    vi.mocked(transport.sessionActivity).mockReturnValue(
      new Promise<void>(() => {
        /* 永不 resolve */
      }) as never,
    )
    const p = loadHistoryWithTaskProbe(get, SID, CWD)
    // 上限之内仍然等门（回放链上的快照 mock 早就 resolve 了）
    await vi.advanceTimersByTimeAsync(799)
    expect(useChatStore.getState().entries).toHaveLength(0)
    // 越过上限：首帧不再等一个不会回来的探活
    await vi.advanceTimersByTimeAsync(50)
    await p
    expect(useChatStore.getState().entries.length).toBeGreaterThan(0)
    expect(useChatStore.getState().historyLoading).toBe(false)
  })

  it('注册表里有在跑任务 → 填顶部任务条并开轮询', async () => {
    vi.mocked(transport.sessionActivity).mockResolvedValue({ ...activity,
      tasks: source([{ sessionId: SID, running: true, taskId: 't9', command: 'npm t', description: '跑集成测试' }]),
    })
    const startTopTaskPolling = vi.fn()
    useChatStore.setState({ startTopTaskPolling } as never)

    await loadHistoryWithTaskProbe(get, SID, CWD)
    expect(useChatStore.getState().topTasks.map((t) => t.taskId)).toEqual(['t9'])
    expect(startTopTaskPolling).toHaveBeenCalledWith(SID, CWD)
  })

  it('宿主探活发现的游离进程只进提示，不进任务条', async () => {
    // 顶栏必须只装 agent 自己认得的任务：游离进程杀不掉，画成任务行就是
    // 给了一个假的可控 affordance。
    vi.mocked(transport.sessionActivity).mockResolvedValue({
      ...activity, probe: source([{ taskId: 'd1', command: 'npm run dev' }]),
      detached: [{ taskId: 'd1', command: 'npm run dev', pid: 4242 }],
    } as never)
    const startTopTaskPolling = vi.fn()
    useChatStore.setState({ startTopTaskPolling } as never)

    await loadHistoryWithTaskProbe(get, SID, CWD)
    const s = useChatStore.getState()
    expect(s.topTasks).toEqual([])
    expect(s.detachedTasks.map((t) => t.taskId)).toEqual(['d1'])
    expect(s.detachedTasks[0].pid).toBe(4242)
    // 提示本身也要有人刷新，否则它永远停在第一次探活的结果
    expect(startTopTaskPolling).toHaveBeenCalledWith(SID, CWD)
  })

  it('同一会话缺口重建时保留分页外已知任务和子代理，来源恢复后按显式终态结算', async () => {
    useChatStore.setState({
      historySessionId: SID, historyCwd: CWD,
      sessions: [{ sessionId: SID, runtimeId: 'example', cwd: CWD }],
      runtimes: [{ id: 'example', name: 'Example', available: true, capabilities: { taskList: true, subagentList: true } }],
      entries: [
        { id: 'job', kind: 'bg_task', title: 'test', taskId: 'job', status: 'started', running: true },
        { id: 'sa', kind: 'subagent', title: 'review', subagentId: 'job', childSessionId: 'child', status: 'started', running: true },
      ],
    })
    vi.mocked(transport.sessionActivity).mockRejectedValueOnce(new Error('offline'))
    await loadHistoryWithTaskProbe(get, SID, CWD)
    expect(get().topTasks.map(t => t.taskId)).toEqual(['job'])
    expect(get().entries).toContainEqual(expect.objectContaining({ kind: 'subagent', childSessionId: 'child', running: true }))
    vi.mocked(transport.sessionActivity).mockResolvedValueOnce({
      ...activity, tasks: source([{ sessionId: SID, taskId: 'job', running: false }]),
    })
    await get().refreshRunningTasks(SID, CWD)
    expect(get().topTasks).toHaveLength(0)
    expect(get().entries).toContainEqual(expect.objectContaining({ kind: 'subagent', running: true }))
  })

  it('没有在跑任务 → 不留 10s 轮询定时器', async () => {
    const startTopTaskPolling = vi.fn()
    useChatStore.setState({ startTopTaskPolling } as never)
    await loadHistoryWithTaskProbe(get, SID, CWD)
    expect(startTopTaskPolling).not.toHaveBeenCalled()
  })

  it('探活落地前会话已被切走 → 不给旧会话开轮询', async () => {
    let settleProbe!: () => void
    vi.mocked(transport.sessionActivity).mockReturnValue(
      new Promise<void>((r) => (settleProbe = r)) as never,
    )
    const startTopTaskPolling = vi.fn()
    useChatStore.setState({ startTopTaskPolling } as never)

    const p = loadHistoryWithTaskProbe(get, SID, CWD)
    useChatStore.setState({ sessionId: 'other', cwd: '/other' } as never)
    settleProbe()
    await p
    expect(startTopTaskPolling).not.toHaveBeenCalled()
  })
})
