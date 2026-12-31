import type { ActivitySubagent } from '../../api/types/session.payloads.generated'
import { connectedRuntime, runtimeInfo } from '../../test/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionHistoryPage } from '../../api/types'
import { transport } from '../../api/client'
import { CAPABILITY_VERSION } from '../../api/types/session.generated'
import { useChatStore } from '../chat'
import { applyUiSettings } from '../settings'
import { clearContinueSessionTimer, runtime } from './globals'
import { resetToolFillCache } from './historyFill'
import { persistConfirmedPermission, saveModeFlags, savePlanMode, clearPlanMode } from './modePersist'
import { sessionInUse, workspaceScope } from './workspace'
import { hostDisconnected } from './runtimes'
import { nativeAllowed } from './native'
import { native } from '../../api/rpc/native'

vi.mock('../../api/client', () => ({
  transport: {
    loadSessionHistory: vi.fn(),
    goalStatus: vi.fn().mockResolvedValue({ goal: null }),
    queueStatus: vi.fn().mockResolvedValue({ queue: [] }),
    sessionResume: vi.fn(),
    sessionState: vi.fn().mockRejectedValue(new Error('unsupported')),
    setRuntimeMode: vi.fn().mockResolvedValue({ permission: 'normal', plan: false, options: [] }),
    loadSession: vi.fn(),
    providers: {
      grok: {
        settings: vi.fn().mockResolvedValue({}),
      },
      catalog: {
        mcpList: vi.fn().mockResolvedValue([]),
      },
    },
    sessionStats: vi.fn(),
    sessionActivity: vi.fn(),
    gitInfo: vi.fn(),
    status: vi.fn(),
    rewindExecute: vi.fn(),
    rewindPoints: vi.fn(),
    onEvent: vi.fn(() => () => {}),
    getConnectionMode: vi.fn(() => 'local'),
    prefsOrigin: vi.fn(() => ''),
    getPrefs: vi.fn(async () => ({ prefs: {} })),
    putPrefs: vi.fn(async () => ({})),
    connect: vi.fn(),
    disconnect: vi.fn(),
  },
}))

const SID = 's-para'
const CWD = '/w'
const source = <Item>(items: Item[]) => ({ state: 'ok' as const, at: 123, complete: true, items })
const activity = (agents: ActivitySubagent[] = []) => ({
  sessionId: SID, runtimeId: 'grok', tasks: source([]), subagents: source(agents), probe: source([]), detached: [],
})
const T0 = 1_700_000_000_000
const COARSE = Math.floor(T0 / 1000)

function simplePage(): SessionHistoryPage {
  return {
    updates: [
      {
        msgSeq: 0,
        timestamp: COARSE,
        method: 'session/update',
        params: {
          sessionId: SID,
          update: {
            sessionUpdate: 'user_message_chunk',
            content: { type: 'text', text: '跑一下' },
          },
          _meta: { agentTimestampMs: T0 },
        },
      },
      {
        msgSeq: 1,
        timestamp: COARSE + 1,
        method: 'session/update',
        params: {
          sessionId: SID,
          update: { sessionUpdate: 'turn_completed', stop_reason: 'end_turn' },
          _meta: { agentTimestampMs: T0 + 1 },
        },
      },
    ],
    promptStarts: [0],
    totalCount: 2,
    hasMore: false,
  }
}

function deferred<T>() {
  let resolve!: (v: T) => void
  let reject!: (e: unknown) => void
  const p = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { p, resolve, reject }
}

/** 一回合宏任务：flush 已排队的全部微任务链。 */
const tick = () => new Promise<void>((r) => setTimeout(r, 0))

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('requestIdleCallback', undefined)
  vi.stubGlobal('cancelIdleCallback', undefined)
  // 代际推进让上个用例的在途请求作废。
  runtime.sessionSwitchGen += 1
  resetToolFillCache()
  vi.mocked(transport.sessionActivity).mockResolvedValue(activity())
  useChatStore.setState({
    sessionId: SID,
    cwd: CWD,
    ...connectedRuntime('grok', { taskList: true, taskProbe: true, subagentList: true, permissions: true, 'grok.mode': true, 'catalog.mcp': true, catalogRuntimeScoped: true }),
    conn: 'ready', sessions: [], workspaces: [],
    selectedHostId: undefined,
    entries: [],
    pending: [],
    permissionMode: undefined,
    historyLoading: false,
    historyLoadingMore: false,
  })
})

afterEach(() => {
  clearContinueSessionTimer()
  useChatStore.getState().stopTopTaskPolling()
  useChatStore.setState({ entries: [], sessionId: undefined, cwd: undefined })
})

it('手动重新打开同一空闲会话，成功的恢复回执解除断线期间的发送限制', async () => {
  const get = useChatStore.getState
  useChatStore.setState({ ...connectedRuntime('codex', { sessionArchive: true }), recovery: { runtimeId: 'codex', reattach: true } })
  vi.mocked(transport.sessionResume).mockResolvedValueOnce({ runtimeId: 'codex' })
  vi.mocked(transport.loadSessionHistory).mockResolvedValueOnce(simplePage())
  await get().continueSession(SID, CWD)
  expect(get().historyLoading).toBe(false)
  expect(hostDisconnected(get())).toBe(false)
})

it('回放恢复会话权限和 Plan，旧 Host 无快照时清掉上一条会话的权限', async () => {
  const get = useChatStore.getState
  useChatStore.setState(connectedRuntime('codex', { sessionArchive: true, sessionModes: true }))
  vi.mocked(transport.sessionResume)
    .mockResolvedValueOnce({ runtimeId: 'codex', modes: { permission: 'read-only', plan: true } })
    .mockResolvedValueOnce({ runtimeId: 'codex' })
  vi.mocked(transport.loadSessionHistory).mockResolvedValue(simplePage())
  await get().continueSession(SID, CWD)
  expect(get().runtimeModeSnapshot).toEqual({ scope: workspaceScope(get()), permission: 'read-only', plan: true })
  await get().continueSession('other', CWD)
  expect(get().runtimeModeSnapshot).toBeUndefined()
})

it('搜索命中尚未绑定运行时的会话，ready 先到时快照仍绑定恢复后的运行时', async () => {
  const get = useChatStore.getState
  useChatStore.setState({ sessionId: 'old', runtimes: [runtimeInfo('pi'), runtimeInfo('grok', { sessionModes: true })] })
  const modes = { permission: 'auto', plan: true }
  vi.mocked(transport.sessionResume).mockImplementationOnce(async () => {
    get().handleEvent({ type: 'ready', sessionId: SID, hostId: get().hostId, cwd: CWD, modes })
    return { runtimeId: 'grok', modes }
  })
  vi.mocked(transport.loadSessionHistory).mockResolvedValueOnce(simplePage())
  await get().continueSession(SID, CWD)
  expect(get().runtimeModeSnapshot).toMatchObject({ scope: workspaceScope(get()), ...modes })
  expect(get()).toMatchObject({ permissionMode: 'auto', planMode: true })
})

it('Codex 恢复响应缺少权限时通过只读会话状态补齐', async () => {
  useChatStore.setState(connectedRuntime('codex', { sessionArchive: true, sessionModes: true }))
  vi.mocked(transport.sessionResume).mockResolvedValueOnce({ runtimeId: 'codex' })
  vi.mocked(transport.sessionState).mockResolvedValueOnce({
    sessionId: SID, runtimeId: 'codex', state: 'idle', busy: false, awaitingInput: false,
    runtimeMode: { permission: 'auto', plan: false },
  })
  vi.mocked(transport.loadSessionHistory).mockResolvedValueOnce(simplePage())
  await useChatStore.getState().continueSession(SID, CWD)
  expect(useChatStore.getState().runtimeModeSnapshot).toEqual({
    scope: workspaceScope(useChatStore.getState()), permission: 'auto', plan: false,
  })
})

it('恢复写入被拒绝时仍展示历史，重新打开同一会话后恢复操作', async () => {
  useChatStore.setState(connectedRuntime('dsh', { sessionArchive: true, 'dsh.schedule': true }))
  vi.mocked(transport.sessionResume).mockRejectedValueOnce({ code: 'session_in_use' }).mockResolvedValueOnce({ runtimeId: 'dsh' })
  vi.mocked(transport.loadSessionHistory).mockResolvedValue(simplePage())
  const get = useChatStore.getState
  await get().continueSession(SID, CWD)
  expect(sessionInUse(get())).toBe(true)
  expect(get().historyLoadError).toBeUndefined()
  expect(get().entries[0]).toMatchObject({ kind: 'user', text: '跑一下' })
  expect(nativeAllowed(get(), native.schedules)).toBe(false)
  const retry = get().continueSession(SID, CWD)
  expect(sessionInUse(get())).toBe(true)
  expect(transport.sessionResume).toHaveBeenLastCalledWith({ sessionId: SID, cwd: CWD, meta: { capriRetryWriter: true } })
  await retry
  expect(nativeAllowed(get(), native.schedules)).toBe(true)
})

it('原生历史的未完成快照只显示已有消息，重新打开同一会话后重新确认写入权', async () => {
  useChatStore.setState(connectedRuntime('codex', { sessionArchive: true }))
  vi.mocked(transport.sessionResume).mockResolvedValue({ runtimeId: 'codex', busy: false })
  const base = simplePage()
  const page = (reason: string) => ({
    ...base,
    updates: [base.updates![0], {
      method: 'session/update', msgSeq: 1, timestamp: COARSE,
      params: { sessionId: SID, update: { sessionUpdate: 'turn_completed', stop_reason: reason, elapsed_ms: 0 } },
    }],
  })
  vi.mocked(transport.loadSessionHistory).mockResolvedValueOnce(page('incomplete')).mockResolvedValueOnce(page('cancelled'))
  const get = useChatStore.getState
  await get().continueSession(SID, CWD)
  expect(get().entries).toMatchObject([{ kind: 'user', text: '跑一下' }])
  expect(get().turnStartedAt).toBeUndefined()
  useChatStore.setState({ sessionInUseScope: workspaceScope(get()) })
  expect(sessionInUse(get())).toBe(true)
  await get().continueSession(SID, CWD)
  expect(sessionInUse(get())).toBe(false)
  expect(get().entries.at(-1)).toMatchObject({ kind: 'session_event', text: expect.stringContaining('Turn cancelled') })
})

describe('continueSession 恢复推理档位', () => {
  const restore = { reasoningEffort: true, restoreSavedEffort: true }
  const saved = { sessionId: SID, cwd: CWD, currentModelId: 'saved', reasoningEffort: 'high' }
  const mapped = {
    currentModelId: 'mapped',
    availableModels: [{ modelId: 'mapped', _meta: { reasoningEffort: 'low' } }],
  }

  beforeEach(() => {
    vi.mocked(transport.loadSessionHistory).mockResolvedValue(simplePage())
    useChatStore.setState({
      runtimeChoice: 'preferred',
      runtimes: [runtimeInfo('preferred'), runtimeInfo('custom', restore)],
      workspaces: [{ label: 'w', cwd: CWD, sessions: [saved] }],
    })
  })

  afterEach(() => { vi.useRealTimers() })

  it.each(['grok', 'custom'])('由 resume 确认 %s 有能力时，模型 ID 映射和窗口重放都保留用户选择', async (runtimeId) => {
    vi.useFakeTimers()
    useChatStore.setState({ runtimes: [runtimeInfo('preferred'), runtimeInfo(runtimeId, restore)] })
    vi.mocked(transport.sessionResume).mockResolvedValue({ runtimeId, models: mapped })
    await useChatStore.getState().continueSession(SID, CWD)
    expect(useChatStore.getState()).toMatchObject({ currentModelId: 'mapped', reasoningEffort: 'high' })
    useChatStore.setState({ reasoningEffort: 'stale' })
    await vi.advanceTimersByTimeAsync(500)
    expect(useChatStore.getState().reasoningEffort).toBe('high')
  })

  it.each(['grok', undefined])('归属为 %s 时不能借用首选运行时的能力', async (runtimeId) => {
    useChatStore.setState({ runtimes: [runtimeInfo('preferred', restore), runtimeInfo('grok', { reasoningEffort: true })] })
    vi.mocked(transport.sessionResume).mockResolvedValue({ runtimeId, models: mapped })
    await useChatStore.getState().continueSession(SID, CWD)
    expect(useChatStore.getState().reasoningEffort).toBe('low')
  })

  it('resume 缺少归属时使用目标会话已登记的运行时', async () => {
    useChatStore.setState({ sessions: [{ sessionId: SID, cwd: CWD, runtimeId: 'custom' }] })
    vi.mocked(transport.sessionResume).mockResolvedValue({ models: mapped })
    await useChatStore.getState().continueSession(SID, CWD)
    expect(useChatStore.getState().reasoningEffort).toBe('high')
  })

  it.each([
    { selectedHostId: 'another' },
    { runtimeHost: 'another' },
    { sessions: [{ sessionId: SID, cwd: CWD, runtimeId: 'preferred' }] },
  ])('不跨主机或运行时恢复旧档位 %o', async (state) => {
    useChatStore.setState(state)
    vi.mocked(transport.sessionResume).mockResolvedValue({ runtimeId: 'custom', models: mapped })
    await useChatStore.getState().continueSession(SID, CWD)
    expect(useChatStore.getState().reasoningEffort).toBe('low')
  })

  it.each([
    { models: { ...mapped, reasoningEffort: '' }, expected: undefined },
    { models: { ...mapped, reasoning_effort: '  ' }, expected: undefined },
    { models: { ...mapped, reasoning_effort: 'medium' }, expected: 'medium' },
    { models: { reasoningEffort: '' }, expected: undefined },
  ])('显式选择或清空优先于历史档位和目录默认值 %o', async ({ expected, models }) => {
    vi.mocked(transport.sessionResume).mockResolvedValue({ runtimeId: 'custom', models })
    await useChatStore.getState().continueSession(SID, CWD)
    expect(useChatStore.getState().reasoningEffort).toBe(expected)
  })

  it('同一模型缺省档位时，普通运行时也可恢复历史选择', async () => {
    vi.mocked(transport.sessionResume).mockResolvedValue({ runtimeId: 'preferred', models: { currentModelId: 'saved' } })
    await useChatStore.getState().continueSession(SID, CWD)
    expect(useChatStore.getState().reasoningEffort).toBe('high')
  })
})

// ── continueSession 并行切会话（2026-09 性能）────────────────────────
// 恢复与历史页并行，活动查询使用确认后的运行时归属。
describe('continueSession 并行切会话', () => {
  it('慢启动时先显示已有历史，原生操作等会话恢复后再开放', async () => {
    vi.useFakeTimers()
    const { getState: get, setState: set } = useChatStore
    set(connectedRuntime('grok', { 'grok.terminal': true }))
    const resume = deferred<Awaited<ReturnType<typeof transport.sessionResume>>>()
    vi.mocked(transport.sessionResume).mockReturnValue(resume.p)
    vi.mocked(transport.loadSessionHistory).mockResolvedValue(simplePage())
    try {
      const pending = get().continueSession(SID, CWD)
      await vi.advanceTimersByTimeAsync(1200)
      expect(get().entries.length).toBeGreaterThan(0)
      expect(nativeAllowed(get(), native.grokTerminals)).toBe(false)
      expect(transport.queueStatus).not.toHaveBeenCalled()
      resume.resolve({ runtimeId: 'grok' })
      await pending
      await vi.advanceTimersByTimeAsync(500)
      expect(nativeAllowed(get(), native.grokTerminals)).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('先显示目标历史模型，再按恢复响应清除已失效的推理档位', async () => {
    const resume = deferred<Awaited<ReturnType<typeof transport.sessionResume>>>()
    vi.mocked(transport.sessionResume).mockReturnValue(resume.p)
    vi.mocked(transport.loadSessionHistory).mockResolvedValue(simplePage())
    useChatStore.setState({
      sessionId: 'previous', currentModelId: 'old', reasoningEffort: 'low',
      sessions: [{ sessionId: SID, cwd: CWD, runtimeId: 'codex' }],
      workspaces: [{ label: 'w', cwd: CWD, sessions: [{ sessionId: SID, cwd: CWD, runtimeId: 'codex', currentModelId: 'saved', reasoningEffort: 'high' }] }],
    })
    const pending = useChatStore.getState().continueSession(SID, CWD)
    expect(useChatStore.getState()).toMatchObject({ currentModelId: 'saved', modelName: 'saved', reasoningEffort: 'high' })
    resume.resolve({ runtimeId: 'codex', models: { currentModelId: 'actual', reasoningEffort: '' } })
    await pending
    expect(useChatStore.getState()).toMatchObject({ currentModelId: 'actual', modelName: 'actual', reasoningEffort: undefined })
    useChatStore.setState({ sessions: [], workspaces: [] })
  })

  it('原生历史回放结束就允许发送，无需等待 SSE 复述窗口', async () => {
    useChatStore.setState(connectedRuntime('external', { sessionArchive: true }))
    vi.mocked(transport.sessionResume).mockResolvedValue({ runtimeId: 'external' })
    vi.mocked(transport.loadSessionHistory).mockResolvedValue(simplePage())
    vi.mocked(transport.gitInfo).mockResolvedValue({} as never)
    vi.mocked(transport.sessionStats).mockResolvedValue({} as never)
    await useChatStore.getState().continueSession(SID, CWD)
    expect(useChatStore.getState().historyLoading).toBe(false)
    expect(useChatStore.getState().historyLoadError).toBeUndefined()
    expect(runtime.continueSessionTimer).toBeNull()
  })

  it('历史快照与恢复并行，确认会话归属后才发探活', async () => {
    const resume = deferred<Record<string, unknown>>()
    const tasks = deferred<ReturnType<typeof activity>>()
    const hist = deferred<SessionHistoryPage>()
    vi.mocked(transport.sessionResume).mockReturnValue(resume.p as never)
    vi.mocked(transport.sessionActivity).mockReturnValue(tasks.p as never)
    vi.mocked(transport.loadSessionHistory).mockReturnValue(hist.p as never)
    vi.mocked(transport.sessionStats).mockResolvedValue({} as never)
    vi.mocked(transport.gitInfo).mockResolvedValue({} as never)
    vi.mocked(transport.status).mockResolvedValue({} as never)

    const p = useChatStore.getState().continueSession(SID, CWD)
    await tick()
    expect(vi.mocked(transport.sessionResume)).toHaveBeenCalledTimes(1)
    expect(transport.sessionActivity).not.toHaveBeenCalled()
    expect(vi.mocked(transport.loadSessionHistory)).toHaveBeenCalledTimes(1)
    expect(vi.mocked(transport.loadSessionHistory)).toHaveBeenCalledWith(
      SID,
      CWD,
      expect.objectContaining({ turnIndex: 1 }),
    )

    resume.resolve({ runtimeId: 'grok' })
    await tick()
    expect(transport.sessionActivity).toHaveBeenCalledWith(SID, 'grok', CWD)
    hist.resolve(simplePage())
    tasks.resolve(activity())
    await p
  })

  it('探活未回时快照回放不落地，探活回后才渲染 entries', async () => {
    const tasks = deferred<ReturnType<typeof activity>>()
    vi.mocked(transport.sessionResume).mockResolvedValue({} as never)
    vi.mocked(transport.sessionActivity).mockReturnValue(tasks.p as never)
    vi.mocked(transport.loadSessionHistory).mockResolvedValue(simplePage() as never)
    vi.mocked(transport.sessionStats).mockResolvedValue({} as never)
    vi.mocked(transport.gitInfo).mockResolvedValue({} as never)
    vi.mocked(transport.status).mockResolvedValue({} as never)

    const p = useChatStore.getState().continueSession(SID, CWD)
    await tick()
    // 快照响应已到手，但探活未回 → 卡在回放前，view 还是空的。
    expect(useChatStore.getState().entries).toEqual([])
    tasks.resolve(activity())
    await p
    expect(useChatStore.getState().entries.length).toBeGreaterThan(0)
  })

  it('resume 失败：失败态收口并清掉已回放内容', async () => {
    vi.mocked(transport.sessionResume).mockRejectedValue(new Error('no resume'))
    vi.mocked(transport.loadSessionHistory).mockResolvedValue(simplePage() as never)
    vi.mocked(transport.sessionStats).mockResolvedValue({} as never)
    vi.mocked(transport.gitInfo).mockResolvedValue({} as never)
    vi.mocked(transport.status).mockResolvedValue({} as never)

    await useChatStore.getState().continueSession(SID, CWD)
    // 快照在并行中已回放成功，失败收口必须把它清掉，统一显示加载失败。
    expect(useChatStore.getState().historyLoadError).toBeTruthy()
    expect(useChatStore.getState().entries).toEqual([])
  })

  it('会话切换不预取 MCP，首次使用才读取权威列表', async () => {
    vi.mocked(transport.sessionResume).mockResolvedValue({} as never)
    vi.mocked(transport.loadSessionHistory).mockResolvedValue(simplePage() as never)
    vi.mocked(transport.sessionStats).mockResolvedValue({} as never)
    vi.mocked(transport.gitInfo).mockResolvedValue({} as never)
    vi.mocked(transport.status).mockResolvedValue({} as never)
    vi.mocked(transport.providers.catalog.mcpList).mockResolvedValue([
      { name: 'server-a', status: 'ready', enabled: true },
      { name: 'server-b', status: 'unavailable', enabled: false },
    ])

    await useChatStore.getState().continueSession(SID, CWD)
    expect(transport.providers.catalog.mcpList).not.toHaveBeenCalled()
    useChatStore.setState({ hostId: 'device', runtimeHost: 'device', selectedHostId: 'device', conn: 'ready' })
    await Promise.all([useChatStore.getState().syncMcpServers(), useChatStore.getState().mcpList()])
    expect(transport.providers.catalog.mcpList).toHaveBeenCalledTimes(1)
    const servers = useChatStore.getState().mcpServers
    expect(servers.length).toBe(2)
    expect(servers[0].name).toBe('server-a')
    expect(servers[0].status).toBe('ready')
    expect(servers[1].name).toBe('server-b')
    expect(servers[1].status).toBe('unavailable')
  })
})

// ── 恢复会话要带上当前全局权限模式 ──────────────────────────────────
// host idle-unload 会 session/close 空闲会话；session/resume|load 新建 agent
// actor 时不会继承全局权限状态。带上 _meta 才能让新 actor 与右下角一致。
describe('continueSession 恢复会话带上权限模式', () => {
  beforeEach(() => {
    saveModeFlags({})
    vi.mocked(transport.loadSessionHistory).mockResolvedValue(simplePage() as never)
    vi.mocked(transport.sessionStats).mockResolvedValue({} as never)
    vi.mocked(transport.gitInfo).mockResolvedValue({} as never)
    vi.mocked(transport.status).mockResolvedValue({} as never)
  })

  afterEach(() => {
    saveModeFlags({})
    clearPlanMode(SID)
    applyUiSettings({})
  })

  it('sessionResume 带上 always-approve 的 yolo/auto 种子', async () => {
    useChatStore.setState({ permissionMode: 'always-approve' })
    vi.mocked(transport.sessionResume).mockResolvedValue({} as never)

    await useChatStore.getState().continueSession(SID, CWD)

    expect(transport.sessionResume).toHaveBeenCalledWith({
      sessionId: SID,
      cwd: CWD,
      meta: { yoloMode: true, autoMode: false },
    })
  })

  it('从默认 Codex 切回 Grok 时等待其配置，恢复成功后才显示 always', async () => {
    const settings = deferred<{ ui: Record<string, unknown> }>()
    const resume = deferred<{ runtimeId: string }>()
    vi.mocked(transport.providers.grok.settings).mockReturnValueOnce(settings.p)
    vi.mocked(transport.sessionResume).mockReturnValueOnce(resume.p)
    vi.mocked(transport.status).mockResolvedValue({ defaultRuntimeId: 'codex', permissionMode: 'ask' })
    useChatStore.setState({
      sessionId: undefined, runtimeChoice: 'codex', permissionMode: 'ask',
      runtimes: [runtimeInfo('codex'), runtimeInfo('grok', { permissions: true, 'grok.mode': true, 'grok.settings': true })],
      sessions: [{ sessionId: SID, cwd: CWD, runtimeId: 'grok' }],
    })
    const loading = useChatStore.getState().continueSession(SID, CWD)
    await tick()
    expect(transport.sessionResume).not.toHaveBeenCalled()
    settings.resolve({ ui: { permission_mode: 'always-approve', yolo: false } })
    await tick()
    expect(useChatStore.getState().permissionMode).toBe('ask')
    expect(transport.sessionResume).toHaveBeenCalledWith({
      sessionId: SID,
      cwd: CWD,
      meta: { yoloMode: true, autoMode: false },
    })
    resume.resolve({ runtimeId: 'grok' })
    await loading
    await tick()
    expect(useChatStore.getState().permissionMode).toBe('always-approve')
    expect(transport.setRuntimeMode).not.toHaveBeenCalled()
  })

  it('忙碌 Grok 的权限与 Plan 快照优先于默认 Codex 的 ask 和忽略的恢复参数', async () => {
    useChatStore.setState({ permissionMode: 'auto' })
    vi.mocked(transport.sessionResume).mockResolvedValue({
      runtimeId: 'grok', busy: true, modes: { currentModeId: 'plan', yoloMode: true, autoMode: false },
    })
    vi.mocked(transport.status).mockResolvedValue({ defaultRuntimeId: 'codex', permissionMode: 'ask' })
    await useChatStore.getState().continueSession(SID, CWD)
    await tick()
    expect(useChatStore.getState()).toMatchObject({ planMode: true, permissionMode: 'always-approve' })
    expect(transport.setRuntimeMode).not.toHaveBeenCalled()
  })

  it('刷新收到已确认的会话权限，进程 ask 和默认配置不能触发另一次全局写入', async () => {
    const grok = runtimeInfo('grok', { permissions: true, 'grok.mode': true, 'grok.settings': true })
    vi.mocked(transport.providers.grok.settings).mockResolvedValueOnce({ ui: { permission_mode: 'auto' } })
    useChatStore.getState().handleEvent({
      type: 'hello', hostId: 'h', ready: true, capabilityVersion: CAPABILITY_VERSION,
      defaultRuntimeId: 'grok', runtimes: [grok], sessionId: SID, cwd: CWD,
      permissionMode: 'ask', modes: { currentModeId: 'plan', yoloMode: true, autoMode: false },
    })
    await tick()
    expect(useChatStore.getState()).toMatchObject({ permissionMode: 'always-approve', planMode: true })
    expect(transport.setRuntimeMode).not.toHaveBeenCalled()
  })

  it('等待 Grok 配置时切换设备，旧请求不能向新设备恢复会话', async () => {
    const settings = deferred<{ ui: Record<string, unknown> }>()
    vi.mocked(transport.providers.grok.settings).mockReturnValueOnce(settings.p)
    useChatStore.setState({
      sessionId: undefined, runtimeChoice: 'codex',
      runtimes: [runtimeInfo('codex'), runtimeInfo('grok', { permissions: true, 'grok.mode': true, 'grok.settings': true })],
      sessions: [{ sessionId: SID, cwd: CWD, runtimeId: 'grok' }],
    })
    const loading = useChatStore.getState().continueSession(SID, CWD)
    useChatStore.setState({ hostId: 'other', runtimeHost: undefined, sessionId: undefined })
    settings.resolve({ ui: { permission_mode: 'always-approve' } })
    await loading
    expect(transport.sessionResume).not.toHaveBeenCalled()
    expect(useChatStore.getState().permissionMode).toBeUndefined()
  })

  it('归属由 resume 补齐时，用同一运行时的状态修正 normal，保留 Plan', async () => {
    useChatStore.setState({
      permissionMode: 'ask', runtimeChoice: 'pi',
      runtimes: [runtimeInfo('pi'), runtimeInfo('grok', { permissions: true, 'grok.mode': true })],
    })
    savePlanMode(SID, false)
    vi.mocked(transport.sessionResume).mockResolvedValue({ runtimeId: 'grok', modes: { currentModeId: 'plan' } })
    vi.mocked(transport.status).mockResolvedValue({ defaultRuntimeId: 'grok', permissionMode: 'always-approve' })
    await useChatStore.getState().continueSession(SID, CWD)
    await tick()
    expect(useChatStore.getState()).toMatchObject({ permissionMode: 'always-approve', planMode: true })
    expect(transport.status).toHaveBeenCalledTimes(1)
    expect(transport.setRuntimeMode).not.toHaveBeenCalled()
  })

  it('只聚焦运行中会话时不应用配置种子，以进程权限为准', async () => {
    useChatStore.setState({ permissionMode: 'ask' })
    applyUiSettings({ permission_mode: 'always-approve' })
    vi.mocked(transport.sessionResume).mockResolvedValue({ busy: true })
    vi.mocked(transport.status).mockResolvedValue({ permissionMode: 'auto' })
    await useChatStore.getState().continueSession(SID, CWD)
    await tick()
    expect(useChatStore.getState().permissionMode).toBe('auto')
    expect(transport.setRuntimeMode).not.toHaveBeenCalled()
  })

  it('用户已确认 normal，配置的 always 和其它运行时的快照均不能覆盖', async () => {
    useChatStore.setState({ permissionMode: 'always-approve' })
    persistConfirmedPermission({ permissionMode: 'always-approve' })
    useChatStore.getState().handleEvent({
      type: 'yolo_mode_changed', params: { permission_mode: 'ask', yolo_mode: false, auto_mode: false },
    })
    applyUiSettings({ permission_mode: 'always-approve' })
    vi.mocked(transport.sessionResume).mockResolvedValue({ runtimeId: 'grok' })
    vi.mocked(transport.status).mockResolvedValue({ defaultRuntimeId: 'pi', permissionMode: 'always-approve' })
    await useChatStore.getState().continueSession(SID, CWD)
    await tick()
    expect(transport.sessionResume).toHaveBeenCalledWith({ sessionId: SID, cwd: CWD })
    expect(useChatStore.getState().permissionMode).toBe('ask')
  })

  it.each([
    { sessionUpdate: 'current_mode_update', modeState: { permissionMode: 'ask' } },
    { sessionUpdate: 'yolo_mode_changed', permission_mode: 'ask', yolo_mode: false },
  ])('历史里的 $sessionUpdate 不能覆盖当前权限', async (update) => {
    const page = simplePage()
    page.updates!.push({ method: 'session/update', msgSeq: 2, timestamp: COARSE + 2,
      params: { sessionId: SID, update } })
    vi.mocked(transport.loadSessionHistory).mockResolvedValue(page)
    useChatStore.setState({ permissionMode: 'always-approve' })
    vi.mocked(transport.sessionResume).mockResolvedValue({ runtimeId: 'grok' })
    await useChatStore.getState().continueSession(SID, CWD)
    expect(useChatStore.getState().permissionMode).toBe('always-approve')
  })

  it('状态读取期间的实时权限变更优先', async () => {
    const status = deferred<Awaited<ReturnType<typeof transport.status>>>()
    vi.mocked(transport.sessionResume).mockResolvedValue({ busy: true })
    vi.mocked(transport.status).mockReturnValue(status.p)
    await useChatStore.getState().continueSession(SID, CWD)
    useChatStore.getState().handleEvent({ type: 'yolo_mode_changed', params: { permission_mode: 'auto' } })
    status.resolve({ permissionMode: 'always-approve' })
    await tick()
    expect(useChatStore.getState().permissionMode).toBe('auto')
  })

  it('恢复失败时保留错误状态，不触发额外的 load 或活动读取', async () => {
    applyUiSettings({ permission_mode: 'always-approve' })
    vi.mocked(transport.sessionResume).mockRejectedValue(new Error('no resume'))
    await useChatStore.getState().continueSession(SID, CWD)
    expect(transport.setRuntimeMode).not.toHaveBeenCalled()
    expect(useChatStore.getState().permissionMode).toBeUndefined()
    expect(transport.sessionActivity).not.toHaveBeenCalled()
    expect(useChatStore.getState().historyLoadError).toBeTruthy()
  })
})

// ── 运行态是会话级：切会话绝不能让上一条会话的 Task / 子代理留在顶部 ──
// syncLiveTasks 对空注册表直接返回（空表不权威，不能据缺失结算），所以只靠
// 下一次轮询收敛不了——切到没有任务的会话时旧行会永久留着（用户报的
// "Task 串对话了"）。
describe('continueSession 清掉上一条会话的运行态', () => {
  beforeEach(() => {
    vi.mocked(transport.sessionResume).mockResolvedValue({} as never)
    vi.mocked(transport.loadSessionHistory).mockResolvedValue(simplePage() as never)
    vi.mocked(transport.sessionStats).mockResolvedValue({} as never)
    vi.mocked(transport.gitInfo).mockResolvedValue({} as never)
    vi.mocked(transport.status).mockResolvedValue({} as never)
  })

  it('上一条会话的 topTasks / detached / scheduledTasks / sessionStatus / runningHook 不跨会话', async () => {
    useChatStore.setState({
      topTasks: [{ taskId: 'old-task', title: '上一条会话的任务' }],
      detachedTasks: [{ taskId: 'old-detached' }],
      detachedHintKey: 'old-detached',
      runningProbeTaskIds: ['old-detached'],
      scheduledTasks: [{ taskId: 'old-sched', prompt: 'loop', interval: '2h' }],
      sessionStatus: { usedPercent: 42, totalCostUsd: 0.5 },
      runningHook: { eventName: 'PreToolUse', count: 1, startedAt: 1 },
    })

    await useChatStore.getState().continueSession(SID, CWD)

    const s = useChatStore.getState()
    expect(s.topTasks).toEqual([])
    expect(s.detachedTasks).toEqual([])
    // 旧 key 必须消失：新会话的探活落地后是"空集"签名（'' / null 都对，
    // 关键是不能再是上一条会话那个 key，否则同一集合永远不再提示）。
    expect(s.detachedHintKey).not.toBe('old-detached')
    expect(s.runningProbeTaskIds).toEqual([])
    expect(s.scheduledTasks).toEqual([])
    expect(s.sessionStatus).toBeUndefined()
    expect(s.runningHook).toBeNull()
  })

  it('上一条会话的子代理索引不跨会话（否则回放里同 id 的 spawn 会被跳过建行）', async () => {
    useChatStore.setState({
      subagentIndex: { 'sa-old': 'e-old' },
      subagentChildIndex: { 'child-old': 'e-old' },
      subagentViews: { 'child-old': { items: [], fetchState: 'loaded' } },
      pendingSubagentFinishes: {
        'sa-old': { status: 'completed' as const },
      },
    })

    await useChatStore.getState().continueSession(SID, CWD)

    const s = useChatStore.getState()
    expect(s.subagentIndex).toEqual({})
    expect(s.subagentChildIndex).toEqual({})
    expect(s.subagentViews).toEqual({})
    expect(s.pendingSubagentFinishes).toEqual({})
  })

  it('本会话注册表里的在跑子代理在回放收口后补回顶部', async () => {
    vi.mocked(transport.sessionActivity).mockResolvedValue(activity([
      {
        subagentId: 'sa-live',
        childSessionId: 'child-live',
        parentSessionId: SID,
        description: '还没跑完的子代理',
        startedAtEpochMs: 1_700_000_000_000,
      },
    ]))

    await useChatStore.getState().continueSession(SID, CWD)

    const s = useChatStore.getState()
    const restored = s.entries.filter((e) => e.kind === 'subagent')
    expect(restored).toHaveLength(1)
    expect(restored[0]).toMatchObject({
      kind: 'subagent',
      running: true,
      subagentId: 'sa-live',
      childSessionId: 'child-live',
      title: '还没跑完的子代理',
      // 注册表的真实派发时刻，不是回放/拉取时刻。
      startedAt: 1_700_000_000_000,
    })
    expect(s.subagentIndex['sa-live']).toBe(restored[0].id)
    expect(s.subagentChildIndex['child-live']).toBe(restored[0].id)
  })

  it('只有子代理在跑（没有任何 Task）也要开轮询收口', async () => {
    vi.mocked(transport.sessionActivity).mockResolvedValue(activity([{ subagentId: 'sa-live', parentSessionId: SID }]))
    const startTopTaskPolling = vi.fn()
    useChatStore.setState({ startTopTaskPolling } as never)

    await useChatStore.getState().continueSession(SID, CWD)
    // 收口在宽限窗口的 microtask 链上，等到它落地。
    await tick()
    await tick()

    expect(startTopTaskPolling).toHaveBeenCalled()
  })
})
