// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { connectedRuntime } from '../../../test/runtime'
import { liveTaskActions } from './liveTasks'
import type { ChatState, SetState } from '../types'

vi.mock('../../../api/client', () => ({
  transport: {
    taskOutput: vi.fn().mockResolvedValue({ taskId: 't1', output: 'new log' }),
  },
}))

import { transport } from '../../../api/client'

function makeState(patch: Partial<ChatState> = {}): ChatState {
  return {
    sessionId: 's1', ...connectedRuntime('worker', { taskOutput: true }),
    cwd: '/w',
    entries: [],
    bgTaskIndex: {},
    viewerTask: undefined,
    ...patch,
  } as unknown as ChatState
}

/**
 * 模拟真实 zustand：`get()` 每次返回**不可变快照**，`set()` 生成新对象。
 * 只有这样才能复现「await 前取的旧快照」被整体写回的行为——若 get()/state
 * 共用同一个可变对象，旧快照与新状态永远是同一个引用，测不出覆盖。
 */
function bind(initial: ChatState) {
  let current = initial
  const set: SetState = (partial) => {
    current = { ...current, ...(typeof partial === 'function' ? partial(current) : partial) }
  }
  return {
    actions: liveTaskActions(set, () => current) as Pick<ChatState, 'refreshTaskOutput' | 'syncLiveTasks'>,
    snapshot: () => current,
    patch: (p: Partial<ChatState>) => {
      current = { ...current, ...p }
    },
  }
}

const bgRow = {
  id: 'e1',
  kind: 'bg_task',
  title: 'task',
  taskId: 't1',
  running: true,
  output: 'old',
} as never

describe('refreshTaskOutput', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(transport.taskOutput as ReturnType<typeof vi.fn>).mockResolvedValue({
      taskId: 't1',
      output: 'fresh log line',
    })
  })

  it('Codex 重开已退出的终端时保留完成事件的输出，只查询仍在运行的终端', async () => {
    const h = bind(makeState({
      ...connectedRuntime('codex', { taskOutput: true, taskOutputLiveOnly: true }),
      activityFinished: new Set(['t1']),
      viewerTask: { taskId: 't1', running: false, completed: true, output: 'final' },
    }))
    await h.actions.refreshTaskOutput('t1')
    expect(transport.taskOutput).not.toHaveBeenCalled()
    expect(h.snapshot().viewerTask?.output).toBe('final')
    await h.actions.refreshTaskOutput('t2')
    expect(transport.taskOutput).toHaveBeenCalledWith('t2', { sessionId: 's1', cwd: '/w' })
  })

  it('请求期间新追加的行不能被请求前的旧快照顶掉', async () => {
    const h = bind(makeState({ entries: [bgRow], bgTaskIndex: { t1: 'e1' } }))
    let release!: (v: unknown) => void
    ;(transport.taskOutput as ReturnType<typeof vi.fn>).mockImplementation(
      () => new Promise((res) => { release = res }),
    )
    const p = h.actions.refreshTaskOutput('t1', 's1', '/w')
    // 在途期间 agent 流式追加了一行（同一会话，isAsyncScopeCurrent 不会拦）。
    h.patch({ entries: [...h.snapshot().entries, { id: 'e2', kind: 'assistant', text: 'hi' } as never] })
    release({ taskId: 't1', output: 'fresh log line' })
    await p

    expect(h.snapshot().entries.map((e) => e.id)).toEqual(['e1', 'e2'])
    expect((h.snapshot().entries[0] as { output?: string }).output).toBe('fresh log line')
  })

  it('请求期间才建的 bg_task 行也能被回写（索引在 await 之后取）', async () => {
    const h = bind(makeState({ entries: [], bgTaskIndex: {} }))
    const p = h.actions.refreshTaskOutput('t1', 's1', '/w')
    h.patch({ entries: [bgRow], bgTaskIndex: { t1: 'e1' } })
    await p
    expect((h.snapshot().entries[0] as { output?: string }).output).toBe('fresh log line')
  })

  it('请求期间切了会话 → 什么都不写', async () => {
    const h = bind(makeState({ entries: [bgRow], bgTaskIndex: { t1: 'e1' } }))
    const p = h.actions.refreshTaskOutput('t1', 's1', '/w')
    h.patch({ sessionId: 'other' })
    await p
    expect((h.snapshot().entries[0] as { output?: string }).output).toBe('old')
  })

  it('日志终态同步摘除任务栏，迟到的运行日志及注册表不能重启已完成任务', async () => {
    const h = bind(makeState({ topTasks: [{ taskId: 't1', title: 'test' }], viewerTask: { taskId: 't1', running: true } }))
    const output = vi.mocked(transport.taskOutput)
    let release!: (value: Awaited<ReturnType<typeof output>>) => void
    output.mockReturnValueOnce(new Promise(resolve => { release = resolve }))
    const stale = h.actions.refreshTaskOutput('t1')
    output.mockResolvedValueOnce({ taskId: 't1', completed: true, failed: true, output: 'final output' })
    await h.actions.refreshTaskOutput('t1')
    release({ taskId: 't1', running: true, output: 'old' })
    await stale
    h.actions.syncLiveTasks('s1', [{ taskId: 't1', sessionId: 's1', running: true }])
    expect(h.snapshot().viewerTask).toMatchObject({ running: false, completed: true, failed: true, output: 'final output' })
    expect(h.snapshot().topTasks).toEqual([])
  })

  it('无 bg_task 行时仍回写打开中的任务查看器', async () => {
    const h = bind(
      makeState({
        entries: [],
        bgTaskIndex: {},
        viewerTask: { taskId: 't1', output: 'old', running: true },
      }),
    )
    await h.actions.refreshTaskOutput('t1', 's1', '/w')
    expect(h.snapshot().viewerTask).toMatchObject({ output: 'fresh log line' })
  })
})

describe('syncLiveTasks', () => {
  it('仅在跑且未失败的后台任务进入 topTasks', () => {
    const tasks = [
      { sessionId: 's1', taskId: 'bg-failed', command: 'ls', failed: true, running: true },
      { sessionId: 's1', taskId: 'bg-done', command: 'sleep 1', running: false },
      { sessionId: 's1', taskId: 'bg-run', command: 'npm run dev', running: true },
    ]
    const h = bind(makeState({ topTasks: [] }))
    h.actions.syncLiveTasks('s1', tasks)
    expect(h.snapshot().topTasks.map((t) => t.taskId)).toEqual(['bg-run'])
  })

  it('后台任务完成后从 topTasks 自动摘除', () => {
    const h = bind(
      makeState({
        topTasks: [{ taskId: 'bg-1', title: 'npm run dev', command: 'npm run dev' }],
      }),
    )
    const tasks = [
      { sessionId: 's1', taskId: 'bg-1', command: 'npm run dev', running: false },
    ]
    h.actions.syncLiveTasks('s1', tasks)
    expect(h.snapshot().topTasks).toEqual([])
  })

  it('注册表结算保留实时日志和输出文件', () => {
    const h = bind(makeState({
      entries: [{ id: 'e1', kind: 'bg_task', taskId: 't1', title: 'task', running: true, output: 'stream', outputFile: '/log' } as never],
      bgTaskIndex: { t1: 'e1' }, topTasks: [],
    }))
    h.actions.syncLiveTasks('s1', [{ sessionId: 's1', taskId: 't1', running: false, failed: true }])
    expect(h.snapshot().entries[0]).toMatchObject({ running: false, status: 'failed', output: 'stream', outputFile: '/log' })
  })

  it('过滤非当前会话的后台任务', () => {
    const tasks = [
      { taskId: 'bg-unknown', running: true, sessionId: '' },
      { taskId: 'bg-other', command: 'npm run dev', running: true, sessionId: 'other-session' },
      { taskId: 'bg-mine', command: 'npm run dev', running: true, sessionId: 's1' },
    ]
    const h = bind(makeState({ sessionId: 's1', topTasks: [] }))
    h.actions.syncLiveTasks('s1', tasks)
    expect(h.snapshot().topTasks.map((t) => t.taskId)).toEqual(['bg-mine'])
  })
})
