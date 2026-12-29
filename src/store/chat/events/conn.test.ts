// @vitest-environment node
import { CAPABILITY_VERSION } from '../../../api/types/session.generated'
import { saveStr, removeKey } from '../../../lib/storage'
import { handleChatEvent } from '../events'
import { runtimeInfo } from '../../../test/runtime'
import { describe, expect, it, vi } from 'vitest'
import { handleConnEvent } from './conn'
import type { AcpEvent, ScrollEntry } from '../../../api/types'
import type { ChatState, SetState } from '../types'

function makeStore(initial: Partial<ChatState> = {}) {
  let state = {
    entries: [],
    refreshHosts: vi.fn(),
    refreshGitInfo: vi.fn(),
    setLayerError: vi.fn(),
    ...initial,
  } as ChatState
  const set = vi.fn(
    (patch: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
      state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) }
    },
  )
  const get = () => state
  return { set: set as unknown as SetState, get, state: () => state }
}

const ready = (over: Partial<Extract<AcpEvent, { type: 'ready' }>> = {}): AcpEvent =>
  ({ type: 'ready', ...over }) as AcpEvent

const runningTool = (): ScrollEntry => ({
  id: 't1',
  kind: 'tool',
  title: 'bash',
  verb: 'run',
  kindName: 'execute',
  status: 'in_progress',
})

describe('handleConnEvent — ready 的本地真相守卫', () => {
  it('恢复会话期间进程级 ready 不探测尚未绑定的工作区', () => {
    const { set, get } = makeStore({ sessionId: 's1', cwd: '/project', historyLoading: true })
    handleConnEvent(set, get, ready())
    expect(get().refreshGitInfo).not.toHaveBeenCalled()
    handleConnEvent(set, get, ready({ sessionId: 's1', cwd: '/project' }))
    expect(get().refreshGitInfo).toHaveBeenCalledOnce()
  })

  it('ignores background startup of another runtime in an empty workspace', () => {
    const { set, get } = makeStore({
      hostId: 'h', runtimeHost: 'h', runtimeChoice: 'pi', conn: 'error',
      runtimes: [runtimeInfo('pi', {}), runtimeInfo('grok', {})], currentModelId: 'pi-model',
    })
    handleConnEvent(set, get, ready({ runtimeId: 'grok' }))
    expect(get()).toMatchObject({ conn: 'error', currentModelId: 'pi-model' })
    handleConnEvent(set, get, ready({ runtimeId: 'pi' }))
    expect(get().conn).toBe('ready')
  })

  it('live 中途（工具运行、无 open 指针、尾部无终止标记）拒绝翻 ready', () => {
    const { set, get, state } = makeStore({
      sessionId: 's1',
      conn: 'busy',
      statusText: 'Running bash…',
      turnStartedAt: 1000,
      entries: [runningTool()],
    })
    handleConnEvent(set, get, ready({ sessionId: 's1' }))
    const s = state()
    // conn 保持 busy、计时器与文案不动——状态行不熄灭
    expect(s.conn).toBe('busy')
    expect(s.turnStartedAt).toBe(1000)
    expect(s.statusText).toBe('Running bash…')
  })

  it('真实终态（尾部带回合终止标记）照常走 ready', () => {
    const { set, get, state } = makeStore({
      sessionId: 's1',
      conn: 'busy',
      statusText: 'Responding…',
      turnStartedAt: 1000,
      entries: [
        { id: 'a', kind: 'assistant', text: 'done', streaming: false },
        { id: 'm', kind: 'session_event', text: 'Worked for 5s' },
      ],
    })
    handleConnEvent(set, get, ready({ sessionId: 's1' }))
    const s = state()
    expect(s.conn).toBe('ready')
    expect(s.phaseText).toBe('就绪')
    expect(s.turnStartedAt).toBeUndefined()
  })

  it('open 流式指针在场时拒绝翻 ready', () => {
    const { set, get, state } = makeStore({
      sessionId: 's1',
      conn: 'busy',
      statusText: 'Responding…',
      turnStartedAt: 1000,
      openAssistantId: 'a1',
      entries: [{ id: 'a1', kind: 'assistant', text: '…', streaming: true }],
    })
    handleConnEvent(set, get, ready({ sessionId: 's1' }))
    const s = state()
    expect(s.conn).toBe('busy')
    expect(s.turnStartedAt).toBe(1000)
    expect(s.statusText).toBe('Responding…')
  })

  it('缺 sid 的 ready 在 live 中途同样被守卫', () => {
    const { set, get, state } = makeStore({
      sessionId: 's1',
      conn: 'busy',
      statusText: 'Running bash…',
      turnStartedAt: 1000,
      entries: [runningTool()],
    })
    handleConnEvent(set, get, ready())
    const s = state()
    expect(s.conn).toBe('busy')
    expect(s.turnStartedAt).toBe(1000)
  })

  it('空闲会话的 ready 行为不变（就绪 + 清残留计时器）', () => {
    const { set, get, state } = makeStore({
      sessionId: 's1',
      conn: 'busy',
      statusText: 'Responding…',
      turnStartedAt: 1000,
      entries: [],
    })
    handleConnEvent(set, get, ready({ sessionId: 's1' }))
    const s = state()
    expect(s.conn).toBe('ready')
    expect(s.phaseText).toBe('就绪')
    expect(s.turnStartedAt).toBeUndefined()
  })
})

describe('handleConnEvent — live_gap 写入滚动区 warn', () => {
  it('大洞 → session_event warning', () => {
    const { set, get, state } = makeStore({ sessionId: 's1', entries: [] })
    handleConnEvent(set, get, {
      type: 'live_gap',
      hostId: 'h',
      fromSeq: 101,
      toSeq: 132,
    })
    const row = state().entries[0]
    expect(row?.kind).toBe('session_event')
    expect(row && row.kind === 'session_event' && row.warning).toBe(true)
    expect(row && row.kind === 'session_event' && row.text).toContain('32 条')
    expect(row && row.kind === 'session_event' && row.text).toContain('刷新')
  })
})

describe('handleConnEvent — hub hello 用注册表快照选 host', () => {
  const hello = (
    over: Partial<Extract<AcpEvent, { type: 'hello' }>> = {},
  ): AcpEvent => ({ type: 'hello', service: 'hub', ...over }) as AcpEvent

  it('hello 带 hosts → refreshHosts 直接收快照，不自己再 GET', () => {
    const { set, get, state } = makeStore({})
    handleConnEvent(set, get, hello({ hosts: [{ hostId: 'h1' } as never], defaultHostId: 'h1' }))
    expect(state().conn).toBe('ready')
    expect(get().refreshHosts).toHaveBeenCalledTimes(1)
    expect(get().refreshHosts).toHaveBeenCalledWith({
      hosts: [{ hostId: 'h1' }],
      defaultHostId: 'h1',
    })
  })

  it('hello 不带 hosts（老 hub）→ 照旧无参 refreshHosts(发 GET)', () => {
    const { set, get, state } = makeStore({})
    handleConnEvent(set, get, hello({}))
    expect(state().conn).toBe('ready')
    expect(get().refreshHosts).toHaveBeenCalledTimes(1)
    expect(get().refreshHosts).toHaveBeenCalledWith(undefined)
  })

  it('hello 带 feSubscribers → 写入在线订阅数；老 hub 不带则保持原值', () => {
    const { set, get, state } = makeStore({})
    handleConnEvent(set, get, hello({ feSubscribers: 3 }))
    expect(state().feSubscribers).toBe(3)

    handleConnEvent(set, get, hello({}))
    expect(state().feSubscribers).toBe(3)
  })
})

// ── 首屏/刷新回锚的会话回放：探活与快照一起发 ─────────────────────────
describe('handleConnEvent — hello 触发的历史回放带任务探活', () => {
  const hostHello = (
    over: Partial<Extract<AcpEvent, { type: 'hello' }>> = {},
  ): AcpEvent =>
    ({ type: 'hello', hostId: 'h1', capabilityVersion: CAPABILITY_VERSION, hostName: 'H1', ready: true, ...over }) as AcpEvent

  it.each([
    { capabilityVersion: undefined },
    { capabilityVersion: CAPABILITY_VERSION - 1 },
    { runtimes: [{ ...runtimeInfo(), capabilityVersion: CAPABILITY_VERSION - 1 }] },
  ])('拒绝旧 Host，清空能力并忽略迟到事件，升级后重新握手 %o', snapshot => {
    const { set, get } = makeStore({ hostId: 'h1', runtimeHost: 'h1', sessionId: 'old',
      workspace: { version: 1, gitWrite: true }, runtimes: [runtimeInfo()], loadHistory: vi.fn() })
    handleChatEvent(set, get, hostHello({ ...snapshot, sessionId: 'old', cwd: '/w' }))
    expect(get()).toMatchObject({ hostUpgradeRequired: true, conn: 'error', sessions: [] })
    expect(get().runtimeHost).toBeUndefined()
    expect(get().workspace).toBeUndefined()
    expect(get().loadHistory).not.toHaveBeenCalled()
    handleChatEvent(set, get, ready({ sessionId: 'old' }))
    expect(get().conn).toBe('error')
    handleChatEvent(set, get, hostHello({ runtimes: [runtimeInfo('pi')] }))
    expect(get()).toMatchObject({ hostUpgradeRequired: false, conn: 'ready', runtimeHost: 'h1', runtimeChoice: 'pi' })
  })

  it('keeps the selected runtime when a default driver reports process state', () => {
    const { set, get } = makeStore({ hostId: 'h1', currentModelId: 'pi-model' })
    const key = 'capri.runtime.h1'
    saveStr(key, 'pi')
    try {
      handleChatEvent(set, get, hostHello({
        defaultRuntimeId: 'grok', runtimes: [runtimeInfo('grok'), runtimeInfo('pi')],
        permissionMode: 'always-approve', busy: true,
        models: { currentModelId: 'grok-model', availableModels: [] },
      }))
      expect(get()).toMatchObject({ conn: 'ready', runtimeChoice: 'pi', currentModelId: 'pi-model' })
      handleChatEvent(set, get, { type: 'yolo_mode_changed', runtimeId: 'grok', params: { permission_mode: 'auto' } })
      expect(get().permissionMode).toBeUndefined()
    } finally {
      removeKey(key)
    }
  })

  it.each([undefined, { permission: 'auto', plan: false }])('重连只恢复当前名册行的模式 %o', runtimeMode => {
    const { set, get } = makeStore({ hostId: 'h1', sessionId: 'b', cwd: '/b', historyLoading: true, planMode: false })
    handleChatEvent(set, get, hostHello({
      sessionId: 'a', cwd: '/a', modes: { permission: 'always-approve', plan: true },
      runtimes: [runtimeInfo('grok', { sessionModes: true })],
      roster: [{ sessionId: 'b', cwd: '/b', runtimeId: 'grok', runtimeMode, state: 'idle', busy: false, awaitingInput: false }],
    }))
    expect(get()).toMatchObject({ sessionId: 'b', planMode: false })
    expect(get().runtimeModeSnapshot?.permission).toBe(runtimeMode?.permission)
    expect(get().runtimeModeSnapshot?.plan).toBe(runtimeMode?.plan)
    expect(get().permissionMode).toBe(runtimeMode?.permission)
  })

  it.each([true, false])('会话列表尚未返回时按本次快照恢复选中会话 busy=%s', busy => {
    const { set, get } = makeStore({ sessions: [], historyLoading: true })
    handleConnEvent(set, get, hostHello({ sessionId: 'current', busy, roster: [
      { sessionId: 'other', busy: true, awaitingInput: false, state: 'active' },
      { sessionId: 'current', busy, awaitingInput: false, state: busy ? 'active' : 'idle' },
    ] }))
    expect(get().conn).toBe(busy ? 'busy' : 'ready')
    expect(get().turnStartedAt != null).toBe(busy)
  })

  it('展示设备启动错误，重新握手后移除旧错误并采用新的显示偏好', () => {
    const setLayerError = vi.fn()
    const { set, get } = makeStore({ hostId: 'h1', setLayerError })
    handleConnEvent(set, get, hostHello({ ready: false, bootError: 'driver offline' }))
    expect(get().conn).toBe('error')
    expect(setLayerError).toHaveBeenCalledWith('host', expect.objectContaining({ message: 'driver offline' }))
    handleConnEvent(set, get, hostHello({ agentDisplay: { showResolvedModel: false } }))
    expect(get().conn).toBe('ready')
    expect(get().deviceAgent).toEqual({ showResolvedModel: false })
    expect(setLayerError).toHaveBeenCalledWith('host', undefined)
    handleConnEvent(set, get, ready({ agentDisplay: { version: '1.2' },
      models: { currentModelId: 'chosen', availableModels: [] } }))
    expect(get()).toMatchObject({ deviceAgent: { version: '1.2' }, currentModelId: 'chosen' })
  })

  it.each([undefined, '/selected'])('新对话草稿重连时保留目录 %s，忽略旧会话的历史和模型', emptyCwd => {
    const { set, get } = makeStore({ hostId: 'h1', draftActive: true, emptyCwd, loadHistory: vi.fn(), runtimeChoice: 'grok' })
    handleConnEvent(set, get, hostHello({ sessionId: 'old', cwd: '/old', busy: true, runtimes: [runtimeInfo()],
      models: { currentModelId: 'old-model', availableModels: [] } }))
    expect(get().sessionId).toBeUndefined()
    expect(get().currentModelId).toBeUndefined()
    expect(get().emptyCwd).toBe(emptyCwd)
    expect(get().conn).toBe('ready')
    expect(get().loadHistory).not.toHaveBeenCalled()
  })

  it('同一直连地址换设备后只恢复新设备自己的目录和能力', () => {
    const { set, get } = makeStore({ hostId: 'old', runtimeHost: 'old', emptyCwd: '/private',
      emptyCwdByHost: { old: '/private', h1: '/project' }, workspace: { version: 1, gitWrite: true } })
    handleConnEvent(set, get, { type: 'hello', hostId: 'h1', capabilityVersion: CAPABILITY_VERSION, ready: true,
      workspace: { version: 1, gitWrite: false } } as AcpEvent)
    expect(get().emptyCwd).toBe('/project')
    expect(get().workspace?.gitWrite).toBe(false)
    expect(get().runtimeHost).toBe('h1')
  })

  it('空时间线 + hello 带 sessionId → 探活先发起，loadHistory 拿到 awaitBeforeReplay', () => {
    const probeP = Promise.resolve([])
    const loadHistory = vi.fn()
    const { set, get } = makeStore({
      entries: [],
      sessionId: undefined,
      cwd: undefined,
      loadHistory,
      prefetchRunningTasks: vi.fn(() => probeP),
      startTopTaskPolling: vi.fn(),
      clearCompletedNotice: vi.fn(),
      topTasks: [],
      detachedTasks: [],
      detachedHintKey: null,
    })
    handleConnEvent(set, get, hostHello({ sessionId: 's1', cwd: '/w' }))
    expect(get().prefetchRunningTasks).toHaveBeenCalledWith('s1', '/w')
    expect(loadHistory).toHaveBeenCalledWith('s1', '/w', {
      awaitBeforeReplay: probeP,
    })
  })

  it('时间线已有内容（中途重连）→ 既不重载也不探活', () => {
    const loadHistory = vi.fn()
    const { set, get } = makeStore({
      entries: [{ id: 'a', kind: 'assistant', text: 'x', streaming: false }],
      sessionId: 's1',
      cwd: '/w',
      loadHistory,
      prefetchRunningTasks: vi.fn(),
      startTopTaskPolling: vi.fn(),
      clearCompletedNotice: vi.fn(),
    })
    handleConnEvent(set, get, hostHello({ sessionId: 's1', cwd: '/w' }))
    expect(get().prefetchRunningTasks).not.toHaveBeenCalled()
    expect(loadHistory).not.toHaveBeenCalled()
  })
})

describe('handleConnEvent — hub_conn 断开清空在线订阅数', () => {
  it('断线 → feSubscribers 清空（重连 hello 回填），不留陈旧数字', () => {
    const { set, get, state } = makeStore({
      feSubscribers: 2,
      layerErrors: {},
      setLayerError: vi.fn(),
    })
    handleConnEvent(set, get, { type: 'hub_conn', online: false } as AcpEvent)
    expect(state().feSubscribers).toBeUndefined()
  })
})
