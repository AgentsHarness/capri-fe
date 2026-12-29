// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { connectedRuntime, runtimeInfo } from '../../../test/runtime'
import { runtime } from '../globals'
import { branchAccess, historyShortcut } from '../commandAccess'
import { workspaceScope } from '../workspace'
import { branchActions } from './branches'
import { sessionOperations } from './sessionOperations'
import { extensionActions } from './extensions'
import type { ChatState, SetState } from '../types'

vi.mock('../../../api/client', () => ({
  transport: {
    sessionResume: vi.fn().mockResolvedValue({}),
    loadSession: vi.fn().mockResolvedValue({}),
    renameSession: vi.fn().mockResolvedValue({}),
    sessionBranch: vi.fn(), sessionRewind: vi.fn(),
    onEvent: vi.fn(() => () => {}),
    getConnectionMode: vi.fn(() => 'local'),
    loadSessionHistory: vi.fn().mockResolvedValue({
      promptStarts: [0],
      totalCount: 2,
      updates: [],
    }),
    goalStatus: vi.fn().mockResolvedValue({ goal: null }),
    gitWorktreeResumeSession: vi
      .fn()
      .mockResolvedValue({ sessionId: 'wt-1', worktreePath: '/wt', effectiveCwd: '/wt/x' }),
    changeArchive: vi.fn().mockResolvedValue({}),
    providers: {
      grok: {
        btw: vi.fn().mockResolvedValue({ answer: '**答案**' }),
        memoryFlush: vi.fn().mockResolvedValue({ flushed: true, disposition: 'flushed', through_turn: 12 }),
        memoryRewrite: vi.fn().mockResolvedValue({
          ok: true,
          result: { rewritten: '## 部署\n\n- eu-west 集群' },
        }),
      },
      catalog: {
        mcpList: vi.fn().mockResolvedValue([]),
      },
    },
  },
}))

vi.mock('../../toast', () => {
  const service = {
    pushToast: vi.fn(),
  }
  return { ...service, toastFor: () => service }
})

import { transport } from '../../../api/client'
import { usePins } from '../../historyPins'
import { restorePlanMode, savePlanMode } from '../modePersist'

/** 最小 ChatState：forkSession 只触碰这里列出的字段。 */
function makeState(patch: Partial<ChatState> = {}): ChatState {
  const state = {
    sessionId: 's1',
    ...connectedRuntime('grok', { fork: true, clone: true, rewindConversation: true, worktreeResume: true,
      nativeDirectDelete: true, catalogRuntimeScoped: true, 'catalog.mcp': true,
      'grok.memory': true, 'grok.memory.manage': true, 'grok.btw': true }),
    workspace: { version: 1, gitWrite: true, worktree: true },
    cwd: '/w',
    conn: 'ready',
    entries: [],
    scheduledTasks: [],
    historyTurnIdx: 0, historyPromptStarts: [0, 2], refreshGitInfo: vi.fn(),
    loadHistory: vi.fn().mockResolvedValue(undefined),
    // 重载走 loadHistoryWithTaskProbe：需要探活与（有才开的）轮询
    prefetchRunningTasks: vi.fn().mockResolvedValue(undefined),
    startTopTaskPolling: vi.fn(),
    applyRunningSubagents: vi.fn(),
    topTasks: [],
    detachedTasks: [],
    detachedHintKey: null,
    continueSession: vi.fn(async (sessionId, cwd) => {
      runtime.sessionSwitchGen++
      Object.assign(state, { sessionId, cwd })
    }),
    refreshSessionLists: vi.fn().mockResolvedValue(undefined),
    clearCompletedNotice: vi.fn(),
    ...patch,
  } as unknown as ChatState
  return state
}

function bind(state: ChatState) {
  const set: SetState = (partial) => {
    Object.assign(state, typeof partial === 'function' ? partial(state) : partial)
  }
  const get = () => state
  return { ...branchActions(set, get), ...sessionOperations(set, get), ...extensionActions(set, get) }
}

describe('branchActions.forkSession', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(transport.sessionBranch).mockResolvedValue({ sessionId: 'fork-1', runtimeId: 'grok', cwd: '/w' })
  })

  it('占用时允许复制到新会话，禁止回退、按节点分叉和创建工作树', async () => {
    const state = makeState()
    state.sessionInUseScope = workspaceScope(state)
    const api = bind(state)
    expect(branchAccess(state)).toMatchObject({ clone: true, fork: false, rewind: false, worktree: false, idle: false })
    await api.forkSession({ entryId: 'prompt' })
    await api.forkSession({ worktree: true })
    expect(transport.sessionBranch).not.toHaveBeenCalled()
    expect(transport.gitWorktreeResumeSession).not.toHaveBeenCalled()
    await api.forkSession()
    expect(transport.sessionBranch).toHaveBeenCalledExactlyOnceWith('s1', 'clone', undefined, { runtimeId: 'grok', cwd: '/w' }, expect.any(String))
    expect(state.sessionId).toBe('fork-1')
    expect(state.pendingBranch).toBeUndefined()
  })

  it('busy → toast 且不发请求（回合中途 fork 快照缺尾部输出）', async () => {
    const state = makeState({ conn: 'busy' })
    await bind(state).forkSession({})
    expect(transport.sessionBranch).not.toHaveBeenCalled()
  })

  it('worktree → 走 resume_session（全量历史），用 effectiveCwd 切换', async () => {
    const state = makeState()
    await bind(state).forkSession({ worktree: true })
    expect(transport.gitWorktreeResumeSession).toHaveBeenCalledWith({
      sessionId: 's1', sourceCwd: '/w', runtimeId: 'grok',
      copyMode: 'dirty', idempotencyKey: expect.any(String),
    })
    expect(transport.sessionBranch).not.toHaveBeenCalled()
    expect(state.continueSession).toHaveBeenCalledWith('wt-1', '/wt/x', expect.objectContaining({ page: expect.any(Object) }))
  })

  it('fork 成功：先切换会话再刷新列表（continueSession 的世代 bump 会使先发的刷新结果被丢弃）', async () => {
    const state = makeState()
    await bind(state).forkSession({})
    const continueOrder = (state.continueSession as ReturnType<typeof vi.fn>).mock
      .invocationCallOrder[0]
    expect(refreshOrder(state)).toBeGreaterThan(continueOrder)
  })

  it('拒绝空分叉点并保留源视图', async () => {
    const state = makeState()
    await bind(state).forkSession({ entryId: ' ' })
    expect(transport.sessionBranch).not.toHaveBeenCalled()
    expect(state.sessionId).toBe('s1')
  })

  it('删除当前会话：先 resetToEmpty（bump 世代）再刷新列表，刷新结果才不会失效', async () => {
    const resetToEmpty = vi.fn()
    const state = makeState({ resetToEmpty })
    await bind(state).deleteSession('s1', '/w')
    expect(transport.changeArchive).toHaveBeenCalledWith({ action: 'deleteDirect', runtimeId: 'grok', sessionId: 's1', cwd: '/w' })
    expect(resetToEmpty).toHaveBeenCalled()
    expect(refreshOrder(state)).toBeGreaterThan(resetToEmpty.mock.invocationCallOrder[0])
    expect(state.refreshSessionLists).toHaveBeenCalled()
  })

  it('在 Grok 会话内也不能直接删除另一条 Codex 记录', async () => {
    const state = makeState({
      runtimes: [runtimeInfo('grok', { nativeDirectDelete: true }), runtimeInfo('codex', { nativeArchive: true, nativeDelete: true })],
      sessions: [{ sessionId: 's1', runtimeId: 'grok' }, { sessionId: 'other', runtimeId: 'codex' }],
    })
    await bind(state).deleteSession('other', '/w')
    expect(transport.changeArchive).not.toHaveBeenCalled()
  })

  it('Pi 仅在 Host 支持时发出明确的永久删除请求', async () => {
    const state = makeState({
      runtimes: [runtimeInfo('grok', { nativeDirectDelete: true }), runtimeInfo('pi')],
      sessions: [{ sessionId: 's1', runtimeId: 'grok' }, { sessionId: 'other', runtimeId: 'pi' }],
    })
    await bind(state).deleteSession('other', '/w')
    expect(transport.changeArchive).not.toHaveBeenCalled()
    state.runtimes = [runtimeInfo('grok', { nativeDirectDelete: true }), runtimeInfo('pi', { nativeDirectDelete: true })]
    await bind(state).deleteSession('other', '/w')
    expect(transport.changeArchive).toHaveBeenCalledExactlyOnceWith({
      sessionId: 'other', runtimeId: 'pi', cwd: '/w', action: 'deleteDirect',
    })
  })

  it('删除历史会话：不 resetToEmpty，仍刷新列表', async () => {
    const resetToEmpty = vi.fn()
    const state = makeState({ resetToEmpty })
    await bind(state).deleteSession('other', '/w')
    expect(resetToEmpty).not.toHaveBeenCalled()
    expect(state.refreshSessionLists).toHaveBeenCalled()
  })

  it('删除会话同步清理 prefs（置顶/待办）、completedNotice 和 planMode', async () => {
    usePins.getState().toggleSessionPin('s-del')
    usePins.getState().setTodoStatus('s-del', 'todo')
    savePlanMode('s-del', true)
    const clearCompletedNotice = vi.fn()
    const state = makeState({ clearCompletedNotice })

    await bind(state).deleteSession('s-del', '/w')

    expect(usePins.getState().pinnedSessions.has('s-del')).toBe(false)
    expect(usePins.getState().todos['s-del']).toBeUndefined()
    expect(clearCompletedNotice).toHaveBeenCalledWith('s-del')
    expect(restorePlanMode('s-del')).toEqual({})
  })
})

/** 统一刷新入口的全局调用序（对照 invocationCallOrder 用）。 */
function refreshOrder(state: ChatState): number {
  return (state.refreshSessionLists as ReturnType<typeof vi.fn>).mock
    .invocationCallOrder[0]
}

describe('history writes on an opaque session', () => {
  const owner = { sessionId: 's1', runtimeId: 'other', cwd: '/w' }
  const point = { entryId: 'native-2', index: 1, hasFileChanges: true }
  const result = { sessionId: 'child', runtimeId: 'other', cwd: '/w', text: 'same', includesTurn: false }
  function managed(capabilities: Record<string, boolean> = { fork: true, clone: true }) {
    return makeState({
      sessions: [owner, { ...owner, sessionId: 'child' }],
      runtimes: [runtimeInfo('other', capabilities)],
      workspace: { version: 1, gitWrite: true, worktree: true },
      entries: [{ id: 'a3', kind: 'assistant', msgSeq: 7, text: 'third' }],
      historyPromptStarts: [0, 3, 6], workspaceEpoch: 1,
    })
  }
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(transport.sessionBranch).mockReset().mockResolvedValue(result)
    vi.mocked(transport.sessionRewind).mockReset()
  })

  it('requires the actual runtime, the device grant and a current idle session', async () => {
    const s = managed({ fork: true, worktreeResume: true, rewindFiles: true })
    expect(branchAccess(s)).toMatchObject({ fork: true, worktree: true, clone: false, rewind: true })
    expect(historyShortcut(managed({ branchTree: true }))).toBe('tree')
    expect(historyShortcut(managed({ fork: true }))).toBe('fork')
    expect(branchAccess({ ...s, workspace: { version: 1, gitWrite: false, worktree: true } })).toMatchObject({ worktree: false, rewind: false })
    for (const patch of [
      { guestIdentity: {} }, { conn: 'busy' }, { runtimeHost: undefined }, { runtimeHost: 'old' },
      { selectedHostId: 'another' }, { compaction: { sessionId: 's1' } }, { pending: [{}] },
      { sessions: [{ ...owner, status: { state: 'awaiting', awaitingInput: true } }] },
    ]) {
      const state = { ...s, ...patch } as ChatState
      expect(historyShortcut(state)).toBeUndefined()
      await bind(state).forkSession({ entryId: 'native-2' })
    }
    expect(transport.sessionBranch).not.toHaveBeenCalled()
  })

  it('requires explicit grants for each branch and workspace operation', () => {
    for (const info of [runtimeInfo(), runtimeInfo('grok', { fork: false, clone: false, rewindConversation: false })]) {
      expect(branchAccess(makeState({ runtimes: [info] }))).toMatchObject({ fork: false, clone: false, rewind: false, worktree: false })
    }
    const grants = runtimeInfo('grok', { worktreeResume: true, rewindAll: true })
    expect(branchAccess(makeState({ runtimes: [grants], workspace: undefined }))).toMatchObject({ worktree: false, rewind: false })
  })

  it('sends one selected entry despite duplicate prompts, and only fills an excluded turn', async () => {
    for (const includesTurn of [false, true]) {
      const s = managed({ fork: true, forkIncludesTurn: includesTurn })
      vi.mocked(transport.sessionBranch).mockResolvedValueOnce({ ...result, includesTurn })
      const api = bind(s)
      const request = api.forkSession({ entryId: point.entryId })
      await api.forkSession({ entryId: point.entryId })
      await request
      expect(s.sessionId).toBe('child')
      expect(transport.loadSessionHistory).toHaveBeenLastCalledWith('child', '/w', { turnIndex: 1, detail: 'lite' })
      expect(s.branchDraft).toEqual(includesTurn ? undefined : { scope: workspaceScope(s), text: 'same' })
      expect(transport.sessionBranch).toHaveBeenLastCalledWith('s1', 'fork', point.entryId, { runtimeId: 'other', cwd: '/w' }, expect.any(String))
    }
    expect(transport.sessionBranch).toHaveBeenCalledTimes(2)
  })

  it('keeps source rows and draft on failed child load, then reopens that exact child', async () => {
    const s = managed()
    s.branchDraft = { scope: workspaceScope(s), text: 'mine' }
    const api = bind(s)
    vi.mocked(transport.loadSessionHistory).mockRejectedValueOnce(new Error('unavailable'))
    await api.forkSession({ entryId: point.entryId })
    expect(s.sessionId).toBe('s1')
    expect(s.entries[0].id).toBe('a3')
    expect(s.branchDraft.text).toBe('mine')
    expect(s.pendingBranch?.sessionId).toBe('child')
    await s.pendingBranch?.reopen?.()
    expect(s.sessionId).toBe('child')
    expect(s.branchDraft.text).toBe('same')
    expect(transport.sessionBranch).toHaveBeenCalledTimes(1)
  })

  it('only permits recovery of a verified child and prevents a second fork while recovery is pending', async () => {
    for (const canReopen of [true, false]) {
      const s = managed()
      const api = bind(s)
      vi.mocked(transport.sessionBranch).mockResolvedValueOnce({ ...result, warning: 'check', canReopen })
      await api.forkSession({ entryId: 'u' })
      await api.forkSession({ entryId: 'u' })
      expect(!!s.pendingBranch?.reopen).toBe(canReopen)
      expect(s.sessionId).toBe('s1')
    }
    expect(transport.sessionBranch).toHaveBeenCalledTimes(2)
  })

  it('reconciles an unknown result before replaying with the same key, then renews after known rejection', async () => {
    const s = managed()
    const api = bind(s)
    const calls = vi.mocked(transport.sessionBranch)
    calls.mockRejectedValueOnce(new Error('lost reply')).mockRejectedValueOnce(Object.assign(new Error('busy'), { httpStatus: 409 }))
    for (let i = 0; i < 3; i++) await api.forkSession({ entryId: 'u' })
    expect(refreshOrder(s)).toBeLessThan(calls.mock.invocationCallOrder[1])
    expect(calls.mock.calls[0]).toEqual(calls.mock.calls[1])
    expect(calls.mock.calls[2][4]).not.toBe(calls.mock.calls[1][4])
    expect(s.sessionId).toBe('child')
  })

  it('keeps the original key across a reconnect and reconciles in the new generation', async () => {
    const s = managed()
    const api = bind(s)
    const calls = vi.mocked(transport.sessionBranch)
    calls.mockImplementationOnce(async () => {
      s.workspaceEpoch = 2
      runtime.sessionSwitchGen++
      throw new Error('lost connection')
    })
    await api.forkSession({ entryId: 'u' })
    expect(s.refreshSessionLists).not.toHaveBeenCalled()
    await api.forkSession({ entryId: 'u' })
    expect(refreshOrder(s)).toBeLessThan(calls.mock.invocationCallOrder[1])
    expect(calls.mock.calls[0]).toEqual(calls.mock.calls[1])
    expect(s.sessionId).toBe('child')
  })

  it('offers the created child when the source becomes busy during the write', async () => {
    const s = managed()
    const api = bind(s)
    vi.mocked(transport.sessionBranch).mockImplementationOnce(async () => {
      s.conn = 'busy'
      return result
    })
    await api.forkSession({ entryId: 'u' })
    expect(s.sessionId).toBe('s1')
    expect(s.pendingBranch?.sessionId).toBe('child')
    s.conn = 'ready'
    await s.pendingBranch?.reopen?.()
    expect(s.sessionId).toBe('child')
    expect(transport.sessionBranch).toHaveBeenCalledTimes(1)
  })

  it('reconciles a committed rewind to the first turn when the empty history omits promptStarts', async () => {
    const s = managed({ rewindConversation: true })
    vi.mocked(transport.sessionRewind).mockRejectedValueOnce(new Error('lost reply'))
    const empty = { updates: [], totalCount: 0, hasMore: false }
    vi.mocked(transport.loadSessionHistory).mockResolvedValueOnce(empty).mockResolvedValueOnce(empty)
    await expect(bind(s).rewindExecute({ index: 0, entryId: 'first', hasFileChanges: false }, 'conversation_only')).rejects.toThrow()
    expect(s.entries).toEqual([])
    expect(s.loadHistory).toHaveBeenCalledWith('s1', '/w')
    expect(s.branchDraft).toBeUndefined()
  })

  it('ignores late results after A → B → A or a new handshake, including resume fallback', async () => {
    const s = managed()
    const api = bind(s)
    vi.mocked(transport.sessionBranch).mockImplementationOnce(async () => {
      runtime.sessionSwitchGen += 2
      return result
    })
    await api.forkSession({ entryId: 'u' })
    expect(transport.sessionResume).not.toHaveBeenCalled()
    vi.mocked(transport.sessionResume).mockImplementationOnce(async () => {
      s.workspaceEpoch = 2
      throw new Error('offline')
    })
    await api.forkSession({ entryId: 'u' })
    expect(s.pendingBranch).toBeUndefined()
    expect(s.sessionId).toBe('s1')
    expect(s.branchDraft).toBeUndefined()
  })

  it('files_only keeps conversations and drafts, enforces preview, and refreshes workspace state', async () => {
    const s = managed({ rewindFiles: true })
    s.branchDraft = { scope: workspaceScope(s), text: 'mine' }
    const api = bind(s)
    await expect(api.rewindExecute(point, 'files_only')).rejects.toThrow()
    expect(transport.sessionRewind).not.toHaveBeenCalled()
    vi.mocked(transport.sessionRewind).mockResolvedValueOnce({ mode: 'files_only', targetPromptIndex: 1, promptText: 'ignore', revertedFiles: ['a'] })
    await api.rewindExecute(point, 'files_only', 'hash', true)
    expect(transport.sessionRewind).toHaveBeenCalledWith({ ...owner, action: 'execute', entryId: 'native-2', mode: 'files_only',
      confirmed: true, previewId: 'hash', confirmConflicts: true }, expect.any(String))
    expect(s.entries[0].id).toBe('a3')
    expect(s.branchDraft.text).toBe('mine')
    expect(s.workspaceGitRevision).toBe(1)
    expect(s.loadHistory).not.toHaveBeenCalled()
    expect(transport.loadSessionHistory).not.toHaveBeenCalled()
  })
})

describe('extensionActions.askBtw', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(transport.providers.grok.btw as ReturnType<typeof vi.fn>).mockResolvedValue({ answer: '**答案**' })
  })

  it('带当前 sessionId 直发 transport.btw（busy 中也发，不进队列）', async () => {
    const state = makeState({ conn: 'busy' })
    await bind(state).askBtw('还剩几步？')
    expect(transport.providers.grok.btw).toHaveBeenCalledWith({
      question: '还剩几步？',
      sessionId: 's1',
    })
  })

  it('等待反馈：先插入 streaming 进行中条目，响应到达后原位更新为答案', async () => {
    const state = makeState()
    const p = bind(state).askBtw('翻译一下')
    // 请求未返回时：一条进行中的 btw 条目（可见等待反馈）。
    expect(state.entries).toHaveLength(1)
    const pending = state.entries[0] as Extract<ChatState['entries'][number], { kind: 'btw' }>
    expect(pending.kind).toBe('btw')
    expect(pending.question).toBe('翻译一下')
    expect(pending.streaming).toBe(true)
    // 默认展开：FE 没有 TUI 的 inline btw panel，折叠 = 答案不可见。
    expect(pending.open).toBe(true)
    await p
    // 原位更新：同一条目变为答案，streaming 收口。
    expect(state.entries).toHaveLength(1)
    const done = state.entries[0] as Extract<ChatState['entries'][number], { kind: 'btw' }>
    expect(done).toMatchObject({
      kind: 'btw',
      answer: '**答案**',
      streaming: false,
      open: true,
    })
  })

  it('失败 → 错误写进同一区块（open 展开直接可见），不静默', async () => {
    ;(transport.providers.grok.btw as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('session not found'))
    const state = makeState()
    await bind(state).askBtw('q')
    expect(state.entries).toHaveLength(1)
    const e = state.entries[0] as Extract<ChatState['entries'][number], { kind: 'btw' }>
    expect(e).toMatchObject({
      kind: 'btw',
      error: 'session not found',
      streaming: false,
      open: true,
    })
  })

  it('无活动会话 → 错误行，不发请求', async () => {
    const state = makeState({ sessionId: undefined })
    await bind(state).askBtw('q')
    expect(transport.providers.grok.btw).not.toHaveBeenCalled()
    expect(state.entries).toHaveLength(1)
    expect(state.entries[0]).toMatchObject({ kind: 'error', text: expect.stringContaining('无活动会话') })
  })

  it('应答晚于切走会话 → 按 id 找不到条目，不污染当前会话滚动区', async () => {
    let resolveBtw: (v: unknown) => void = () => {}
    ;(transport.providers.grok.btw as ReturnType<typeof vi.fn>).mockImplementation(
      () => new Promise((res) => { resolveBtw = res }),
    )
    const state = makeState()
    const p = bind(state).askBtw('慢问题')
    // 请求未返回期间用户切走：loadHistory 重建 → entries 换成新会话的。
    state.entries = []
    state.sessionId = 'other'
    resolveBtw({ answer: '迟到的答案' })
    await p
    expect(state.entries).toHaveLength(0)
  })
})

describe('extensionActions.memoryFlush', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('开始行先落，结果行取 RPC 响应（回合号 + 耗时 + /memory 查看）', async () => {
    const state = makeState()
    await bind(state).memoryFlush()
    expect(transport.providers.grok.memoryFlush).toHaveBeenCalledWith('s1')
    expect(state.entries.map((e) => (e as { text?: string }).text)).toEqual([
      '正在刷新记忆…',
      expect.stringMatching(/^记忆已刷新至第 12 回合。\uff08\d+\.\d+s\uff09· \/memory 查看$/),
    ])
    // 命令结束把状态位还回空闲，不留下命令文案
    expect(state.statusText).toBe('')
  })

  it('disposition=busy → 结果行是 warning，不宣称刷新成功', async () => {
    ;(transport.providers.grok.memoryFlush as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      flushed: false,
      disposition: 'busy',
    })
    const state = makeState()
    await bind(state).memoryFlush()
    expect(state.entries[1]).toMatchObject({
      kind: 'session_event',
      text: expect.stringContaining('已有一次记忆刷新在进行中。'),
      warning: true,
    })
  })

  it('请求失败 → 错误行（开始行保留，用户看得到命令确实跑过）', async () => {
    ;(transport.providers.grok.memoryFlush as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('boom'),
    )
    const state = makeState()
    await bind(state).memoryFlush()
    expect(state.entries[0]).toMatchObject({ text: '正在刷新记忆…' })
    expect(state.entries[1]).toMatchObject({
      kind: 'error',
      text: expect.stringContaining('记忆刷新失败: boom'),
    })
  })

  it('无活动会话 → 错误行，不发请求', async () => {
    const state = makeState({ sessionId: undefined })
    await bind(state).memoryFlush()
    expect(transport.providers.grok.memoryFlush).not.toHaveBeenCalled()
    expect(state.entries).toHaveLength(1)
    expect(state.entries[0]).toMatchObject({
      kind: 'error',
      text: expect.stringContaining('无活动会话'),
    })
  })

  it('命令在飞时置状态行项（label + 计时），落定后清空', async () => {
    let resolveFlush: ((v: unknown) => void) | undefined
    ;(transport.providers.grok.memoryFlush as ReturnType<typeof vi.fn>).mockImplementationOnce(
      () => new Promise((res) => { resolveFlush = res }),
    )
    const state = makeState()
    const p = bind(state).memoryFlush()
    expect(state.memoryCommandPending).toMatchObject({
      sessionId: 's1',
      label: 'Flushing memory…',
      startedAt: expect.any(Number),
    })
    resolveFlush!({ flushed: true, disposition: 'flushed', through_turn: 3 })
    await p
    expect(state.memoryCommandPending).toBeUndefined()
    expect(state.statusText).toBe('')
  })

  it('命令期间用户切走会话 → 结果行不落到新视图', async () => {
    let resolveFlush: ((v: unknown) => void) | undefined
    ;(transport.providers.grok.memoryFlush as ReturnType<typeof vi.fn>).mockImplementationOnce(
      () => new Promise((res) => { resolveFlush = res }),
    )
    const state = makeState()
    const p = bind(state).memoryFlush()
    state.sessionId = 'other'
    state.entries = []
    resolveFlush!({ flushed: true, disposition: 'flushed', through_turn: 3 })
    await p
    expect(state.entries).toHaveLength(0)
    expect(state.memoryCommandPending).toBeUndefined()
  })
})

describe('extensionActions.rememberNote', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(transport.providers.grok.memoryRewrite as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      result: { rewritten: '## 部署\n\n- eu-west 集群' },
    })
  })

  it('有会话 → memoryRewrite 带显式 sessionId 与原文；反馈行含改写稿与原文', async () => {
    const state = makeState({
      cwd: '/w',
      entries: [
        { id: 'u1', kind: 'user', text: '第一段对话' },
        { id: 'u2', kind: 'user', text: '第二段对话' },
      ],
    })
    await bind(state).rememberNote('部署用 eu-west')
    expect(transport.providers.grok.memoryRewrite).toHaveBeenCalledWith(
      's1',
      '部署用 eu-west',
      expect.stringContaining('CWD: /w'),
    )
    const ctx = (transport.providers.grok.memoryRewrite as ReturnType<typeof vi.fn>).mock
      .calls[0][2] as string
    expect(ctx).toContain('- 第一段对话')
    expect(ctx).toContain('- 第二段对话')
    expect(state.entries).toHaveLength(3)
    const e = state.entries[2] as { kind: string; text: string }
    expect(e.kind).toBe('session_event')
    expect(e.text).toContain('改写稿')
    expect(e.text).toContain('eu-west 集群')
    expect(e.text).toContain('部署用 eu-west')
  })

  it('rewritten 缺失 → 展示原文（不回退到提示词路径）', async () => {
    ;(transport.providers.grok.memoryRewrite as ReturnType<typeof vi.fn>).mockResolvedValue({
      ok: true,
      result: {},
    })
    const state = makeState()
    await bind(state).rememberNote('原文笔记')
    expect(transport.providers.grok.memoryRewrite).toHaveBeenCalled()
    expect(state.entries).toHaveLength(1)
    expect(state.entries[0]).toMatchObject({
      kind: 'session_event',
      text: expect.stringContaining('原文笔记'),
    })
  })

  it('无活动会话 → 错误行，不发请求', async () => {
    const state = makeState({ sessionId: undefined })
    await bind(state).rememberNote('x')
    expect(transport.providers.grok.memoryRewrite).not.toHaveBeenCalled()
    expect(state.entries).toHaveLength(1)
    expect(state.entries[0]).toMatchObject({
      kind: 'error',
      text: expect.stringContaining('无活动会话'),
    })
  })

  it('请求失败 → 错误行可见', async () => {
    ;(transport.providers.grok.memoryRewrite as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('rewrite failed'),
    )
    const state = makeState()
    await bind(state).rememberNote('x')
    expect(state.entries).toHaveLength(1)
    expect(state.entries[0]).toMatchObject({
      kind: 'error',
      text: expect.stringContaining('rewrite failed'),
    })
  })

  it('改写期间占状态行（无截止的模型调用不能让等待无反馈），落定后清空', async () => {
    let resolveRewrite: ((v: unknown) => void) | undefined
    ;(transport.providers.grok.memoryRewrite as ReturnType<typeof vi.fn>).mockImplementationOnce(
      () => new Promise((res) => { resolveRewrite = res }),
    )
    const state = makeState()
    const p = bind(state).rememberNote('部署用 eu-west')
    expect(state.memoryCommandPending).toMatchObject({
      sessionId: 's1',
      label: '正在改写记忆笔记…',
      startedAt: expect.any(Number),
    })
    resolveRewrite!({ ok: true, result: { rewritten: '## 部署' } })
    await p
    expect(state.memoryCommandPending).toBeUndefined()
  })

  it('改写期间用户切走会话 → 结果行不落到新视图，状态位也清掉', async () => {
    let resolveRewrite: ((v: unknown) => void) | undefined
    ;(transport.providers.grok.memoryRewrite as ReturnType<typeof vi.fn>).mockImplementationOnce(
      () => new Promise((res) => { resolveRewrite = res }),
    )
    const state = makeState()
    const p = bind(state).rememberNote('x')
    state.sessionId = 'other'
    state.entries = []
    resolveRewrite!({ ok: true, result: { rewritten: '## x' } })
    await p
    expect(state.entries).toHaveLength(0)
    expect(state.memoryCommandPending).toBeUndefined()
  })
})

describe('branchActions.rewindExecute', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(transport.sessionRewind as ReturnType<typeof vi.fn>).mockResolvedValue({
      success: true, mode: 'conversation_only',
      targetPromptIndex: 1,
      promptText: 'hi',
    })
    ;(transport.loadSessionHistory as ReturnType<typeof vi.fn>).mockResolvedValue({
      promptStarts: [0],
      totalCount: 2,
      updates: [],
    })
  })

  /** 4 条滚动区条目：轮 0 的 user+assistant 与轮 1 的 user+assistant。 */
  const twoTurns = [
    { id: 'u0', msgSeq: 0, kind: 'user', text: '第一问' },
    { id: 'a0', msgSeq: 1, kind: 'assistant', text: '第一答' },
    { id: 'u1', msgSeq: 2, kind: 'user', text: '第二问' },
    { id: 'a1', msgSeq: 3, kind: 'assistant', text: '第二答' },
  ] as ChatState['entries']

  it('成功 → 本地按 target 立即截断，对齐后全量重载（scheduledTasks 暂存跨重载）', async () => {
    const state = makeState({
      historyTurnIdx: 0,
      entries: twoTurns,
      scheduledTasks: [{ taskId: 't1' } as never],
    })
    ;(transport.sessionRewind as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      success: true, mode: 'conversation_only',
      targetPromptIndex: 1,
    })
    await bind(state).rewindExecute({ index: 1, entryId: 'entry-1', hasFileChanges: false }, 'conversation_only')
    // 轮 1 起的条目被本地截掉，显示立即正确。
    expect(state.entries.map((e) => e.id)).toEqual(['u0', 'a0'])
    // 对齐探针（promptStarts=[0] ≤ target 1）通过后才重载，且只重载一次。
    expect(transport.loadSessionHistory).toHaveBeenCalledTimes(1)
    // 探针只要 promptStarts：恒传 detail=meta（与精简回放开关无关，不拉整页）。
    expect(transport.loadSessionHistory).toHaveBeenCalledWith('s1', '/w', {
      turnIndex: 1,
      detail: 'meta',
    })
    expect(state.loadHistory).toHaveBeenCalledWith('s1', '/w')
    expect(state.scheduledTasks).toHaveLength(1)
  })

  it('缺少回退目标时拒绝不完整回执', async () => {
    vi.mocked(transport.sessionRewind).mockResolvedValueOnce({ mode: 'conversation_only' })
    const state = makeState()
    await expect(bind(state).rewindExecute({ index: 1, entryId: 'entry-1', hasFileChanges: false }, 'conversation_only')).rejects.toThrow('回退结果与所选目标不一致')
  })

  it('首次探针未对齐（marker 未落盘）→ 退避重试，对齐后才重载', async () => {
    vi.useFakeTimers()
    try {
      ;(transport.sessionRewind as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        success: true, mode: 'conversation_only',
        targetPromptIndex: 2,
      })
      // 探针 1：未截断（3 轮 > target 2）；探针 2：标记已落盘（2 轮）。
      ;(transport.loadSessionHistory as ReturnType<typeof vi.fn>)
        .mockResolvedValueOnce({ promptStarts: [0, 1, 2], totalCount: 9, updates: [] })
        .mockResolvedValueOnce({ promptStarts: [0, 1], totalCount: 4, updates: [] })
      const state = makeState({ historyTurnIdx: 0, entries: twoTurns })
      const p = bind(state).rewindExecute({ index: 2, entryId: 'entry-2', hasFileChanges: false }, 'conversation_only')
      await vi.advanceTimersByTimeAsync(250)
      await p
      expect(transport.loadSessionHistory).toHaveBeenCalledTimes(2)
      expect(state.loadHistory).toHaveBeenCalledTimes(1)
      // 等待期间显示保持本地截断（轮 2 起被删）。
      expect(state.entries.map((e) => e.id)).toEqual(['u0', 'a0', 'u1', 'a1'])
    } finally {
      vi.useRealTimers()
    }
  })

  it('重试窗口内始终未对齐 → 保留本地截断视图、不重载，状态行提示未就绪', async () => {
    vi.useFakeTimers()
    try {
      ;(transport.sessionRewind as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
        success: true, mode: 'conversation_only',
        targetPromptIndex: 1,
      })
      // 所有探针都返回未截断的历史（marker 始终未落盘 / 会话走 agent 透传）。
      ;(transport.loadSessionHistory as ReturnType<typeof vi.fn>).mockResolvedValue({
        promptStarts: [0, 1, 2],
        totalCount: 9,
        updates: [],
      })
      const state = makeState({ historyTurnIdx: 0, entries: twoTurns })
      const p = bind(state).rewindExecute({ index: 1, entryId: 'entry-1', hasFileChanges: false }, 'conversation_only')
      // 0 + 250 + 500 + 750 = 4 次探针全部未对齐后收口。
      await vi.advanceTimersByTimeAsync(1500)
      await p
      expect(transport.loadSessionHistory).toHaveBeenCalledTimes(4)
      expect(state.loadHistory).not.toHaveBeenCalled()
      // 过期页不覆盖本地截断：轮 1 起的条目仍被删掉。
      expect(state.entries.map((e) => e.id)).toEqual(['u0', 'a0'])
      expect(state.statusText).toContain('历史刷新未就绪')
    } finally {
      vi.useRealTimers()
    }
  })

  it('切走会话后响应到达 → 不截断新会话视图、不重载旧会话', async () => {
    ;(transport.sessionRewind as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      success: true, mode: 'conversation_only',
      targetPromptIndex: 1,
    })
    // RPC 期间整体替换状态对象（zustand set → 新快照）：get() 闭包读取
    // 可变 current，rewindExecute 开头捕获的 s 停留在旧对象——与真实
    // store 的「旧快照 vs 新状态」一致，会话切换守卫才能生效。bind 的
    // get 固定绑定参数对象，这里手写同款 set/get。
    let current = makeState({ entries: twoTurns })
    const set: SetState = (partial) => {
      Object.assign(current, typeof partial === 'function' ? partial(current) : partial)
    }
    const api = branchActions(set, () => current)
    const p = api.rewindExecute({ index: 1, entryId: 'entry-1', hasFileChanges: false }, 'conversation_only')
    // RPC 返回前用户切走：状态对象换成新会话。
    current = {
      ...current,
      sessionId: 'other',
      entries: [{ id: 'nx', kind: 'user', text: '新会话' }],
    }
    await p
    expect(current.entries.map((e) => e.id)).toEqual(['nx'])
    expect(current.loadHistory).not.toHaveBeenCalled()
  })

  it('切走会话后成功响应到达 → 状态行与 branchDraft 也不写进新视图', async () => {
    ;(transport.sessionRewind as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      success: true, mode: 'conversation_only',
      targetPromptIndex: 1,
      promptText: '被回退的那条 prompt',
    })
    let current = makeState({ entries: twoTurns, statusText: '就绪' })
    const set: SetState = (partial) => {
      Object.assign(current, typeof partial === 'function' ? partial(current) : partial)
    }
    const api = branchActions(set, () => current)
    const p = api.rewindExecute({ index: 1, entryId: 'entry-1', hasFileChanges: false }, 'conversation_only')
    current = { ...current, sessionId: 'other', statusText: '就绪', branchDraft: { scope: 'new', text: '新会话草稿' } }
    await p
    expect(current.statusText).toBe('就绪')
    expect(current.branchDraft?.text).toBe('新会话草稿')
  })

  it('切走会话后请求失败 → 不在新会话里落「回退失败」错误行（仍向上抛）', async () => {
    ;(transport.sessionRewind as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('rewind failed'),
    )
    let current = makeState({ entries: twoTurns })
    const set: SetState = (partial) => {
      Object.assign(current, typeof partial === 'function' ? partial(current) : partial)
    }
    const api = branchActions(set, () => current)
    const p = api.rewindExecute({ index: 1, entryId: 'entry-1', hasFileChanges: false }, 'conversation_only')
    current = { ...current, sessionId: 'other', entries: [{ id: 'nx', kind: 'user', text: '新会话' }] }
    await expect(p).rejects.toThrow('rewind failed')
    expect(current.entries.map((e) => e.id)).toEqual(['nx'])
  })
})

describe('syncMcpServers', () => {
  beforeEach(() => {
    vi.mocked(transport.providers.catalog.mcpList).mockReset()
  })

  it('拉取 /api/session/catalog/mcp/list 并沉淀为规范的 mcpServers 结构，保留已有的诊断信息', async () => {
    ;(transport.providers.catalog.mcpList as ReturnType<typeof vi.fn>).mockResolvedValueOnce([
      {
        name: 'linear',
        displayName: 'Linear Issue Tracker',
        status: 'ready',
        enabled: true,
        tools: [{ name: 'create_issue', displayName: 'Create Issue' }],
        toolCount: 1,
      },
      {
        name: 'github',
        status: 'unavailable',
        enabled: false,
      },
    ])

    const state = makeState({
      mcpServers: [{ name: 'linear', reason: 'initialized', detail: undefined }],
      mcpVersion: 0,
    })
    const actions = bind(state) as Pick<ChatState, 'syncMcpServers'>

    await actions.syncMcpServers()
    expect(transport.providers.catalog.mcpList).toHaveBeenCalled()
    expect(state.mcpServers.length).toBe(2)
    const linear = state.mcpServers.find((s) => s.name === 'linear')
    expect(linear?.displayName).toBe('Linear Issue Tracker')
    expect(linear?.status).toBe('ready')
    expect(linear?.reason).toBe('initialized')
    expect(linear?.toolCount).toBe(1)
    expect(state.mcpVersion).toBe(0) // 必须不自增 mcpVersion，防止触发面板监听死循环
  })

  it('支持传入 prefetched 列表，直接应用而不重复调用 transport.mcpList', async () => {
    const state = makeState({ mcpServers: [], mcpVersion: 0 })
    const actions = bind(state) as Pick<ChatState, 'syncMcpServers'>

    await actions.syncMcpServers([
      { name: 'direct-server', status: 'ready', enabled: true },
    ])
    expect(transport.providers.catalog.mcpList).not.toHaveBeenCalled()
    expect(state.mcpServers.length).toBe(1)
    expect(state.mcpServers[0].name).toBe('direct-server')
  })

  it('切换会话后忽略旧 MCP 同步的响应和诊断', async () => {
    vi.mocked(transport.providers.catalog.mcpList).mockResolvedValueOnce([
      { name: 'previous', status: 'ready', enabled: true },
    ])
    const state = makeState({ mcpServers: [], mcpVersion: 1 })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const pending = bind(state).syncMcpServers()
      state.sessionId = 's2'
      state.mcpServers = [{ name: 'current', status: 'ready' }]
      await pending
      expect(state.mcpServers.map(server => server.name)).toEqual(['current'])
      expect(warn).not.toHaveBeenCalled()
    } finally {
      warn.mockRestore()
    }
  })

  it('网络异常时不崩溃，吞下错误并保持原有 mcpServers 不变', async () => {
    ;(transport.providers.catalog.mcpList as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error('network error'))
    const state = makeState({
      mcpServers: [{ name: 'existing', status: 'ready' }],
      mcpVersion: 1,
    })
    const actions = bind(state) as Pick<ChatState, 'syncMcpServers'>

    await actions.syncMcpServers()
    expect(state.mcpServers.length).toBe(1)
    expect(state.mcpServers[0].name).toBe('existing')
  })

  it('renameSession 成功时同步更新 sessions 与 workspaces 标题并立即刷新列表', async () => {
    vi.mocked(transport.renameSession).mockResolvedValueOnce({ title: 'new-name' } as never)
    const state = makeState({
      sessionId: 's1',
      sessionTitle: 'old-name',
      sessions: [{ sessionId: 's1', title: 'old-name', runtimeId: 'opencode', cwd: '/w' }],
      workspaces: [{ cwd: '/w', label: 'w', sessions: [{ sessionId: 's1', title: 'old-name', cwd: '/w' }] }],
    })
    await bind(state).renameSession('new-name')
    expect(state.sessionTitle).toBe('new-name')
    expect(state.sessions[0].title).toBe('new-name')
    expect(state.workspaces[0].sessions[0].title).toBe('new-name')
    expect(state.refreshSessionLists).toHaveBeenCalledWith(1, { immediate: true })
  })
})
