import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initChat } from './init'
import type { ChatState, SetState } from '../types'
import type { StoreApi } from 'zustand'
import { MODE_FLAGS_KEY, PLAN_FLAGS_KEY } from '../modePersist'
import { saveJSON } from '../../../lib/storage'

let eventHandler: ((ev: unknown) => void) | undefined

vi.mock('../../../api/client', () => ({
  transport: {
    onEvent: vi.fn((fn: (ev: unknown) => void) => {
      eventHandler = fn
      return () => {
        eventHandler = undefined
      }
    }),
    connect: vi.fn(),
    status: vi.fn(async () => ({ pendingRequests: [] })),
    disconnect: vi.fn(),
    getConnectionMode: vi.fn(() => 'local'),
  },
}))

vi.mock('../../promptQueue', () => {
  const service = {
    applyQueueChanged: vi.fn(),
  }
  return { ...service, queueFor: () => service }
})

vi.mock('../../historyPins', () => ({
  usePins: {
    subscribe: () => () => {},
    getState: () => ({
      syncPrefsFromHub: vi.fn(),
    }),
  },
}))

vi.mock('../globals', async (original) => {
  const service = {
    ...(await original<typeof import('../globals')>()),
    bufferHistoryWindowEvent: vi.fn(),
    clearContinueSessionTimer: vi.fn(),
    clearPeerSessionLoad: vi.fn(),
  }
  return { ...service, globalsFor: () => service }
})

// 只替换探活/重建入口，保留 loadHistory 模块的其余导出（sessionLoad 等
// 也 import 它）。
vi.mock('../loadHistory', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../loadHistory')>()),
  loadHistoryWithTaskProbe: vi.fn(),
}))

vi.mock('../../settings', () => {
  const service = {
    onUiSettingsReady: vi.fn(),
    onUiSettingsChange: vi.fn(() => () => {}),
    uiString: vi.fn(() => undefined),
    uiBool: vi.fn(() => false),
    uiSettings: vi.fn(() => ({})),
    toolCallDensity: vi.fn(() => 'compact-all-grouped'),
    densityCollapsesEdits: vi.fn(() => false),
    densityCollapsesCommands: vi.fn(() => false),
  }
  return { ...service, settingsFor: () => service }
})

describe('initChat 多会话与双 FE 全局模式同步', () => {
  let state: Partial<ChatState>
  let set: SetState
  let get: () => ChatState
  let api: StoreApi<ChatState>

  beforeEach(() => {
    state = {
      sessionId: 'sess-current',
      pending: [],
      xaiRequests: [],
      historyLoading: false,
      historyLoadingMore: false,
      subagentChildIndex: {},
      permissionMode: 'always-approve',
      handleEvent: vi.fn(),
      stopTopTaskPolling: vi.fn(),
      refreshGitInfo: vi.fn(),
    }
    set = vi.fn((patch) => {
      const next = typeof patch === 'function' ? patch(state as ChatState) : patch
      Object.assign(state, next)
    }) as unknown as SetState
    get = () => state as ChatState
    api = {
      getState: get,
      setState: set as unknown as StoreApi<ChatState>['setState'],
      subscribe: vi.fn(() => () => {}),
      getInitialState: get,
    }
  })

  afterEach(() => {
    eventHandler = undefined
    vi.clearAllMocks()
    localStorage.clear()
  })

  it('直连断线立即撤销目录和轮询，旧代次的请求不能在重连后写回', () => {
    const cleanup = initChat(set, get, api)
    set({ mode: 'local', runtimeHost: 'h', workspaceEpoch: 5, historyLoading: true })
    eventHandler!({ type: 'local_sse_disconnected' })
    expect(get().runtimeHost).toBeUndefined()
    expect(get().workspaceEpoch).toBe(6)
    expect(get().stopTopTaskPolling).toHaveBeenCalledTimes(1)
    cleanup()
  })

  it('回放期间立即处理 Hub 连接与设备变更，防止断线前的请求落到新连接', () => {
    const cleanup = initChat(set, get, api)
    set({ mode: 'hub', historyLoading: true })
    const offline = { type: 'hub_conn', online: false }
    const changed = { type: 'hosts_changed' }
    eventHandler!(offline)
    eventHandler!(changed)
    cleanup()
    expect(state.handleEvent).toHaveBeenCalledWith(offline)
    expect(state.handleEvent).toHaveBeenCalledWith(changed)
  })

  it('全局事件族（yolo_mode_changed）即使携带非当前会话的 sessionId 也不得被过滤', () => {
    const cleanup = initChat(set, get, api)
    expect(eventHandler).toBeDefined()

    // 模拟来自另一个会话 sess-other 的 yolo_mode_changed 事件
    eventHandler!({
      type: 'yolo_mode_changed',
      sessionId: 'sess-other',
      params: { yolo_mode: false, auto_mode: false, permission_mode: 'ask' },
    })

    // 必须成功放行给 handleEvent，不能被单会话过滤丢弃
    expect(state.handleEvent).toHaveBeenCalledWith({
      type: 'yolo_mode_changed',
      sessionId: 'sess-other',
      params: { yolo_mode: false, auto_mode: false, permission_mode: 'ask' },
    })

    cleanup()
  })

  it('普通会话事件（如 chunk/tool_call）带其它会话 sessionId 时必须被过滤', () => {
    const cleanup = initChat(set, get, api)

    eventHandler!({
      type: 'chunk',
      sessionId: 'sess-other',
      text: 'hello from other session',
    })

    // 普通事件不属于当前会话，不得放行给主 handleEvent
    expect(state.handleEvent).not.toHaveBeenCalled()

    cleanup()
  })

  it('检索引擎状态流（search_fuzzy_status）即使 sessionId 是 "agent" 也要放行', () => {
    // host 用 agent 自报的 sessionId 给 fuzzy 状态打标签（字面量 "agent"，
    // 永远不等于会话 UUID）——顶层会话过滤一旦拦截，@ 选择器就再也拿不到
    // 任何匹配结果。
    const cleanup = initChat(set, get, api)

    const ev = {
      type: 'search_fuzzy_status',
      sessionId: 'agent',
      params: { sessionId: 'agent', searchId: 'sr-1', matches: [], done: true },
    }
    eventHandler!(ev)

    expect(state.handleEvent).toHaveBeenCalledWith(ev)

    cleanup()
  })

  it('live_gap（补拉认赔）→ 走历史重建，不落回滚动区警告', async () => {
    const { loadHistoryWithTaskProbe } = await import('../loadHistory')
    state.sessionId = 'sess-current'
    state.cwd = '/w'
    state.historyLoading = false
    state.historyLoadingMore = false
    state.handleEvent = vi.fn()
    const cleanup = initChat(set, get, api)

    eventHandler!({ type: 'live_gap', hostId: 'h1', fromSeq: 101, toSeq: 132 })

    expect(loadHistoryWithTaskProbe).toHaveBeenCalledWith(
      expect.anything(),
      'sess-current',
      '/w',
    )
    expect(state.handleEvent).not.toHaveBeenCalled()

    cleanup()
  })

  it('live_gap 无活动会话（无法重建）→ 保留滚动区警告', () => {
    state.sessionId = undefined
    state.cwd = undefined
    state.historyLoading = false
    state.historyLoadingMore = false
    state.handleEvent = vi.fn()
    const cleanup = initChat(set, get, api)

    const ev = { type: 'live_gap', hostId: 'h1', fromSeq: 101, toSeq: 132 }
    eventHandler!(ev)

    expect(state.handleEvent).toHaveBeenCalledWith(ev)

    cleanup()
  })

  it('同源多 Tab 同步：监听 storage 事件可在另一 Tab 切换模式后即时同步', () => {
    const cleanup = initChat(set, get, api)

    // 初始状态是 always-approve
    expect(state.permissionMode).toBe('always-approve')

    // 模拟另一个 Tab 切换为 normal 模式并写入 localStorage
    saveJSON(MODE_FLAGS_KEY, { confirmedAsk: true })
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: MODE_FLAGS_KEY,
        newValue: JSON.stringify({ confirmedAsk: true }),
      }),
    )

    // 本 Tab 应立即更新为 normal 模式
    expect(set).toHaveBeenCalledWith({ permissionMode: undefined })
    expect(state.permissionMode).toBeUndefined()

    // 模拟另一个 Tab 切换为 always-approve（旧记录仍可读，含 yoloMode）
    saveJSON(MODE_FLAGS_KEY, { yoloMode: true, permissionMode: 'always-approve' })
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: MODE_FLAGS_KEY,
        newValue: JSON.stringify({ yoloMode: true, permissionMode: 'always-approve' }),
      }),
    )

    expect(state.permissionMode).toBe('always-approve')

    cleanup()
  })

  it('同源多 Tab 同步：监听 storage 事件可在另一 Tab 切换/退出当前会话 planMode 时即时同步', () => {
    state.sessionId = 'sess-current'
    state.planMode = false
    const cleanup = initChat(set, get, api)

    // 模拟另一个 Tab 将当前会话 sess-current 切换为 plan 模式
    saveJSON(PLAN_FLAGS_KEY, { 'sess-current': true, 'sess-other': false })
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: PLAN_FLAGS_KEY,
        newValue: JSON.stringify({ 'sess-current': true }),
      }),
    )

    // 本 Tab 当前会话立即开启 planMode
    expect(state.planMode).toBe(true)

    // 模拟另一个 Tab 退出 plan 模式（例如审批通过 exit_plan_mode 或 Shift+Tab）
    saveJSON(PLAN_FLAGS_KEY, { 'sess-current': false, 'sess-other': false })
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: PLAN_FLAGS_KEY,
        newValue: JSON.stringify({ 'sess-current': false }),
      }),
    )

    // 本 Tab 当前会话立即关闭 planMode
    expect(state.planMode).toBe(false)

    // 模拟另一个 Tab 修改了非当前会话 sess-other 的 plan 模式，本会话不受影响
    saveJSON(PLAN_FLAGS_KEY, { 'sess-current': false, 'sess-other': true })
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: PLAN_FLAGS_KEY,
        newValue: JSON.stringify({ 'sess-other': true }),
      }),
    )
    expect(state.planMode).toBe(false)

    cleanup()
  })

  it('git_head_changed 即使携带非当前会话 sessionId 也放行（payload 里才是权威 sid）', () => {
    const cleanup = initChat(set, get, api)
    const ev = {
      type: 'git_head_changed',
      sessionId: 'sess-other',
      params: { sessionId: 'sess-current', branch: 'feat' },
    }
    eventHandler!(ev)
    expect(state.handleEvent).toHaveBeenCalledWith(ev)
    cleanup()
  })

  it('historyLoading 窗口仍放行 git_head_changed（fade-in 前就要换分支）', () => {
    state.historyLoading = true
    const cleanup = initChat(set, get, api)
    const ev = {
      type: 'git_head_changed',
      sessionId: 'sess-current',
      params: { sessionId: 'sess-current', branch: 'feat' },
    }
    eventHandler!(ev)
    expect(state.handleEvent).toHaveBeenCalledWith(ev)
    cleanup()
  })

  it('前台持续接收原生目录变化，隐藏和断开时暂停，回到前台只补拉一次', () => {
    vi.useFakeTimers()
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
    const cleanup = initChat(set, get, api)
    try {
      const refresh = vi.fn().mockResolvedValue(undefined)
      set({ conn: 'ready', refreshSessionLists: refresh, runtimes: [] })
      vi.advanceTimersByTime(90_000)
      expect(refresh).not.toHaveBeenCalled()
      set({ runtimes: [{ id: 'custom', name: 'Custom', available: true, capabilities: { sessionArchive: true } }] })
      vi.advanceTimersByTime(90_000)
      expect(refresh).toHaveBeenCalledTimes(1)
      expect(state.refreshGitInfo).not.toHaveBeenCalled()
      visibility.mockReturnValue('hidden')
      vi.advanceTimersByTime(180_000)
      expect(refresh).toHaveBeenCalledTimes(1)
      visibility.mockReturnValue('visible')
      document.dispatchEvent(new Event('visibilitychange'))
      window.dispatchEvent(new Event('focus'))
      expect(refresh).toHaveBeenCalledTimes(2)
      eventHandler!({ type: 'local_sse_disconnected' })
      set({ conn: 'connecting' })
      vi.advanceTimersByTime(90_000)
      expect(refresh).toHaveBeenCalledTimes(2)
    } finally {
      cleanup()
      visibility.mockRestore()
      vi.useRealTimers()
    }
  })

  it('窗口重新聚焦时补拉 gitInfo（外部切分支、通知丢失的兜底）', () => {
    const cleanup = initChat(set, get, api)
    window.dispatchEvent(new Event('focus'))
    expect(state.refreshGitInfo).toHaveBeenCalled()
    cleanup()
  })
})
