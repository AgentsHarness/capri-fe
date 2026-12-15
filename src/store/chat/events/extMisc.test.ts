import { connectedRuntime } from '../../../test/runtime'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { handleExtMiscEvent } from './extMisc'
import { transport } from '../../../api/client'
import type { AcpEvent, ScrollEntry } from '../../../api/types'
import type { ChatState, SetState } from '../types'
import { markPlanExitApproved, resetPlanExitApprovedForTest, restorePlanMode } from '../modePersist'

function makeStore(initial: Partial<ChatState> = {}) {
  let state = { entries: [], sessionId: 's1', ...initial } as ChatState
  const set = vi.fn(
    (patch: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
      state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) }
    },
  )
  const get = () => state
  return { set: set as unknown as SetState, get, state: () => state }
}

describe('handleExtMiscEvent — ext_notification 渲染边界', () => {
  it.each(['x.ai/some_future_notification', 'x.ai/fs_notify'])('generic 方法 %s 不套用 typed 事件的静默策略', method => {
    const { set, get, state } = makeStore({ sessionId: 's1' })
    handleExtMiscEvent(set, get, {
      type: 'ext_notification',
      method,
      sessionId: 's1',
      params: {},
    } as AcpEvent)
    expect(state().entries).toHaveLength(1)
    expect(state().entries[0]).toMatchObject({
      kind: 'status',
      text: `扩展通知: ${method}`,
    })
  })

  // 每建一个新会话约 15 条，且会话 id 铸造前的阶段 sessionId 显式为
  // null（grok session_setup.rs）——渲染出来既刷屏又无法归属会话。
  it('x.ai/session/setup 静默：不写任何条目', () => {
    const { set, get, state } = makeStore({ sessionId: 's1' })
    for (const phase of ['auth', 'resolveWorkspace']) {
      handleExtMiscEvent(set, get, {
        type: 'ext_notification',
        method: 'x.ai/session/setup',
        params: { method: 'session/new', phase, sessionId: null },
      } as AcpEvent)
    }
    expect(state().entries).toHaveLength(0)
    expect(set).not.toHaveBeenCalled()
  })
})

describe('handleExtMiscEvent — session_interjection', () => {
  it('实时收到 session_interjection 广播时，生成带 isInterjection: true 的 user 行', () => {
    const { set, get, state } = makeStore({ sessionId: 's1' })
    const ev: AcpEvent = {
      type: 'session_interjection',
      sessionId: 's1',
      params: { text: '提交完了就部署fe' },
    }
    const handled = handleExtMiscEvent(set, get, ev)
    expect(handled).toBe(true)
    const users = state().entries.filter(
      (e): e is Extract<ScrollEntry, { kind: 'user' }> => e.kind === 'user',
    )
    expect(users).toHaveLength(1)
    expect(users[0]).toMatchObject({
      kind: 'user',
      text: '提交完了就部署fe',
      isInterjection: true,
      expanded: false,
    })
  })

  it('非当前会话的 session_interjection 被忽略', () => {
    const { set, get, state } = makeStore({ sessionId: 's1' })
    const ev: AcpEvent = {
      type: 'session_interjection',
      sessionId: 'other-session',
      params: { text: 'other' },
    }
    handleExtMiscEvent(set, get, ev)
    expect(state().entries).toHaveLength(0)
  })
})

describe('handleExtMiscEvent — models_update', () => {
  it('仅通知当前会话重新读取标准目录，保留已确认的模型与档位', () => {
    const { set, get, state } = makeStore({ modelName: 'GLM', reasoningEffort: 'high', runtimeModelRevision: 2 })
    const params = { currentModelId: 'another', reasoningEffort: 'low', availableModels: [] }
    handleExtMiscEvent(set, get, { type: 'models_update', sessionId: 'other', params })
    expect(state().runtimeModelRevision).toBe(2)
    handleExtMiscEvent(set, get, { type: 'models_update', sessionId: 's1', params })
    expect(state()).toMatchObject({ runtimeModelRevision: 3, modelName: 'GLM', reasoningEffort: 'high' })
  })
})

describe('handleExtMiscEvent — model 与 session_rewound 跨会话同步', () => {
  it('非当前会话的 model 事件：更新侧边栏 workspaces 缓存中对应会话的 currentModelId', () => {
    const ws = [
      {
        cwd: '/work',
        label: 'work',
        sessions: [
          { sessionId: 's1', cwd: '/work', currentModelId: 'grok-3' },
          { sessionId: 'other-session', cwd: '/work', currentModelId: 'grok-3' },
        ],
      },
    ]
    const { set, get, state } = makeStore({
      sessionId: 's1',
      modelName: 'Grok 3',
      workspaces: ws,
    })

    const ev: AcpEvent = {
      type: 'model',
      sessionId: 'other-session',
      modelId: 'grok-4',
      modelName: 'Grok 4',
    } as AcpEvent

    handleExtMiscEvent(set, get, ev)

    // 本会话当前模型不变
    expect(state().modelName).toBe('Grok 3')
    // workspaces 里 other-session 的 currentModelId 更新为 grok-4
    const target = state().workspaces[0].sessions.find((s) => s.sessionId === 'other-session')
    expect(target?.currentModelId).toBe('grok-4')
  })

  it('session_rewound 只在权威历史已对齐后重放，迟到的广播不能直接裁掉新消息', async () => {
    const refreshSessionLists = vi.fn()
    const entries = [
      { id: 'u0', kind: 'user' as const, text: 'q0' },
      { id: 'a0', kind: 'assistant' as const, text: 'a0' },
      { id: 'u1', kind: 'user' as const, text: 'q1' },
      { id: 'a1', kind: 'assistant' as const, text: 'a1' },
    ].map((row, msgSeq) => ({ ...row, msgSeq }))
    const loadHistory = vi.fn(async () => {})
    const probe = vi.spyOn(transport, 'loadSessionHistory').mockResolvedValue({ updates: [], totalCount: 2, promptStarts: [0] })
    const { set, get, state } = makeStore({
      sessionId: 's1',
      cwd: '/work',
      entries, historyPromptStarts: [0, 2],
      refreshSessionLists, scheduledTasks: [], loadHistory,
    })

    const ev: AcpEvent = {
      type: 'session_rewound',
      sessionId: 's1',
      targetPromptIndex: 1,
    } as AcpEvent

    handleExtMiscEvent(set, get, ev)

    expect(refreshSessionLists).toHaveBeenCalled()
    expect(state().entries).toEqual(entries)
    await vi.waitFor(() => expect(loadHistory).toHaveBeenCalledWith('s1', '/work'))
    probe.mockRestore()
  })
})

describe('handleExtMiscEvent — modes_update 同步 composer plan', () => {
  beforeEach(() => {
    resetPlanExitApprovedForTest()
  })

  it('modes_update 事件更新其他会话的 planMode 时，安全更新本地 planModes 缓存且不影响当前会话', () => {
    const { set, get, state } = makeStore({
      sessionId: 's1',
      planMode: false,
    })

    const ev: AcpEvent = {
      type: 'modes_update',
      sessionId: 'other-session',
      modes: { currentModeId: 'plan' },
    } as AcpEvent

    handleExtMiscEvent(set, get, ev)

    // 当前会话 s1 planMode 不受影响
    expect(state().planMode).toBe(false)
    // other-session 的 planMode 写入了缓存
    const restored = restorePlanMode('other-session')
    expect(restored.planMode).toBe(true)
  })

  it('当前会话 modes_update currentModeId=plan → composer planMode 打开', () => {
    const { set, get, state } = makeStore({
      sessionId: 's1',
      planMode: false,
    })
    handleExtMiscEvent(set, get, {
      type: 'modes_update',
      sessionId: 's1',
      modes: { currentModeId: 'plan' },
    } as AcpEvent)
    expect(state().planMode).toBe(true)
    expect(restorePlanMode('s1')).toEqual({ planMode: true })
  })

  it('exit_plan_mode 宽限内迟到的 plan-ON 不写入 planModes 缓存', () => {
    markPlanExitApproved()
    const { set, get, state } = makeStore({
      sessionId: 's1',
      planMode: false,
    })
    handleExtMiscEvent(set, get, {
      type: 'modes_update',
      sessionId: 's1',
      modes: { currentModeId: 'plan' },
    } as AcpEvent)
    expect(state().planMode).toBe(false)
    expect(restorePlanMode('s1')).toEqual({})
  })

  it('当前会话 modes_update currentModeId=default → composer 退出 plan', () => {
    const { set, get, state } = makeStore({
      sessionId: 's1',
      planMode: true,
      permissionMode: 'plan',
    })
    handleExtMiscEvent(set, get, {
      type: 'modes_update',
      sessionId: 's1',
      modes: { currentModeId: 'default' },
    } as AcpEvent)
    expect(state().planMode).toBe(false)
    expect(state().permissionMode).toBeUndefined()
    expect(restorePlanMode('s1')).toEqual({ planMode: false })
  })
})

describe('handleExtMiscEvent — commands_update / config_options_update / model', () => {
  it('只用当前会话的公开命令更新 slash 菜单', () => {
    const { set, get, state } = makeStore({ sessionId: 's1', ...connectedRuntime('demo', { commands: true }), conn: 'ready' })
    const command = { name: 'deploy', description: 'deploy app', argHint: 'env', invocation: '/tool:Deploy', source: 'prompt' }
    const advertised = { ...command, _meta: { qualifiedName: 'team:deploy', scope: 'team', path: '/private' } }
    handleExtMiscEvent(set, get, {
      type: 'commands_update',
      sessionId: 's1',
      commands: [advertised, { name: 'bad', invocation: '/bad --args' }],
    })
    expect(state().catalogs?.commands?.data).toEqual([command])
    for (const malformed of [{ availableCommands: [{ name: 'stale' }] }, { commands: {} }]) {
      handleExtMiscEvent(set, get, { type: 'commands_update', sessionId: 's1', ...malformed } as unknown as AcpEvent)
      expect(state().catalogs?.commands?.data).toEqual([command])
    }
  })

  it('非当前会话的 commands_update 不改 slash 菜单', () => {
    const { set, get, state } = makeStore({
      sessionId: 's1',
      ...connectedRuntime('demo', { commands: true }), conn: 'ready',
      catalogs: { commands: { key: 'previous', data: [{ name: 'keep', description: 'k' }] } },
    })
    handleExtMiscEvent(set, get, {
      type: 'commands_update',
      sessionId: 'other',
      commands: [{ name: 'deploy', description: 'd' }],
    } as AcpEvent)
    expect(state().catalogs?.commands?.data).toEqual([{ name: 'keep', description: 'k' }])
  })

  it('config_options_update 同步模型名与思考档位', () => {
    const { set, get, state } = makeStore({ sessionId: 's1' })
    handleExtMiscEvent(set, get, {
      type: 'config_options_update',
      sessionId: 's1',
      configOptions: [
        {
          id: 'model',
          currentValue: 'grok-4',
          options: [{ value: 'grok-4', name: 'Grok 4' }],
        },
        { id: 'reasoning_effort', currentValue: 'high' },
      ],
    } as AcpEvent)
    expect(state().modelName).toBe('Grok 4')
    expect(state().reasoningEffort).toBe('high')
  })

  it('model 换模且未带 effort → 清掉旧模型档位', () => {
    const { set, get, state } = makeStore({
      sessionId: 's1',
      modelName: 'Grok 3',
      reasoningEffort: 'high',
      workspaces: [],
    })
    handleExtMiscEvent(set, get, {
      type: 'model',
      sessionId: 's1',
      modelId: 'grok-4',
      modelName: 'Grok 4',
    } as AcpEvent)
    expect(state().modelName).toBe('Grok 4')
    expect(state().reasoningEffort).toBeUndefined()
  })
})
