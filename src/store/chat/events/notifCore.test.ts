// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { handleNotifCore } from './notifCore'
import type { ChatState, SetState } from '../types'
import type { WireEvent } from './wire'
import { resetPlanExitApprovedForTest } from '../modePersist'
import { connectedRuntime } from '../../../test/runtime'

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

describe('handleNotifCore — auto_compact 的相位文案', () => {
  it('空闲时 auto_compact_completed 只写相位，不把反馈槽占住', () => {
    const { set, get, state } = makeStore({
      conn: 'ready',
      phaseText: '就绪',
      statusText: '',
    })
    const handled = handleNotifCore(
      set,
      get,
      { type: 'session_notification', sessionId: 's1' } as WireEvent,
      'auto_compact_completed',
      {},
    )
    expect(handled).toBe(true)
    expect(state().phaseText).toBe('Waiting for response…')
    expect(state().statusText).toBe('')
  })

  it('无 tokens_after 时仍展示耗时，有 tokens_after 时展示前后 token 与耗时', () => {
    const { set, get, state } = makeStore({ conn: 'ready', phaseText: '就绪', statusText: '' })
    const ev = { type: 'session_notification', sessionId: 's1' } as WireEvent
    handleNotifCore(set, get, ev, 'auto_compact_completed', {
      reason: 'manual',
      tokens_before: 491594,
      tokens_after: 0,
      elapsed_ms: 36966,
    })
    handleNotifCore(set, get, ev, 'auto_compact_completed', {
      reason: 'auto',
      elapsed_ms: 5000,
    })
    handleNotifCore(set, get, ev, 'auto_compact_completed', {
      reason: 'manual',
      tokens_before: 491594,
      tokens_after: 19475,
      elapsed_ms: 36966,
    })
    const texts = state().entries.map((e) => ('text' in e ? e.text : ''))
    expect(texts).toEqual([
      '压缩完成 (37.0s)',
      '自动压缩完成 (5.0s)',
      '压缩完成: 492K → 19K tokens (37.0s)',
    ])
  })
})

describe('handleNotifCore — 后台任务生命周期刷新会话名册', () => {
  it('有实时计数的运行（liveTaskCensus）使用推送，否则继续刷新', () => {
    for (const [runtimeId, liveTaskCensus] of [['codex', true], ['grok', false]] as const) {
      const refreshSessions = vi.fn().mockResolvedValue(undefined)
      const { set, get } = makeStore({
        ...connectedRuntime(runtimeId, liveTaskCensus ? { liveTaskCensus: true } : {}),
        sessions: [{ sessionId: 's1', runtimeId, bgRunning: 1 }], topTasks: [], bgTaskIndex: {}, refreshSessions,
      })
      const event = { type: 'session_notification', sessionId: 's1' } as WireEvent
      handleNotifCore(set, get, event, 'task_backgrounded', { task_id: 't-1', command: 'sleep 100' })
      handleNotifCore(set, get, event, 'task_completed', { task_snapshot: { task_id: 't-1', exit_code: 0 } })
      expect(refreshSessions).toHaveBeenCalledTimes(liveTaskCensus ? 0 : 2)
    }
  })

  it('task_backgrounded 触发一次 refreshSessions（侧栏 bg 徽标）', () => {
    const refreshSessions = vi.fn().mockResolvedValue(undefined)
    const { set, get } = makeStore({
      entries: [],
      topTasks: [],
      bgTaskIndex: {},
      refreshSessions,
    } as Partial<ChatState>)
    handleNotifCore(
      set,
      get,
      { type: 'session_notification', sessionId: 's1' } as WireEvent,
      'task_backgrounded',
      { sessionUpdate: 'task_backgrounded', task_id: 't-1', command: 'sleep 100' },
    )
    expect(refreshSessions).toHaveBeenCalledTimes(1)
  })

  it('task_completed 触发一次 refreshSessions（撤掉侧栏 bg 徽标）', () => {
    const refreshSessions = vi.fn().mockResolvedValue(undefined)
    const { set, get } = makeStore({
      entries: [
        { id: 'e-1', kind: 'bg_task', taskId: 't-1', title: 'sleep', status: 'started', running: true },
      ],
      topTasks: [],
      bgTaskIndex: { 't-1': 'e-1' },
      phaseText: 'Waiting for response…',
      conn: 'busy',
      refreshSessions,
    } as unknown as Partial<ChatState>)
    handleNotifCore(
      set,
      get,
      { type: 'session_notification', sessionId: 's1' } as WireEvent,
      'task_completed',
      { sessionUpdate: 'task_completed', task_snapshot: { task_id: 't-1', command: 'sleep 100', exit_code: 0 } },
    )
    expect(refreshSessions).toHaveBeenCalledTimes(1)
  })
})

describe('handleNotifCore — current_mode_update', () => {
  beforeEach(() => {
    resetPlanExitApprovedForTest()
  })

  it('currentModeId=plan → 当前会话进入 plan', () => {
    const { set, get, state } = makeStore({ planMode: false })
    const handled = handleNotifCore(
      set,
      get,
      { type: 'session_notification', sessionId: 's1' } as WireEvent,
      'current_mode_update',
      { sessionUpdate: 'current_mode_update', currentModeId: 'plan' },
    )
    expect(handled).toBe(true)
    expect(state().planMode).toBe(true)
  })

  it('currentModeId=default → 当前会话退出 plan', () => {    const { set, get, state } = makeStore({
      planMode: true,
      permissionMode: 'plan',
    })
    handleNotifCore(
      set,
      get,
      { type: 'session_notification', sessionId: 's1' } as WireEvent,
      'current_mode_update',
      { sessionUpdate: 'current_mode_update', currentModeId: 'default' },
    )
    expect(state().planMode).toBe(false)
    expect(state().permissionMode).toBeUndefined()
  })

  // 跨会话过滤已上移到分发层（events/sessionNotif.ts + attribution.ts），
  // 对应用例见 sessionDispatch.test.ts。
})

describe('handleNotifCore — session_ended（grok 1.0.89 新增）', () => {
  it('写一行会话结束提示并带上 reason', () => {
    const { set, get, state } = makeStore({ entries: [] })
    const handled = handleNotifCore(
      set,
      get,
      { type: 'session_notification', sessionId: 's1' } as WireEvent,
      'session_ended',
      { sessionUpdate: 'session_ended', reason: 'closed by another client' },
    )
    expect(handled).toBe(true)
    const last = state().entries[state().entries.length - 1]
    expect(last?.kind).toBe('session_event')
    expect(String(last && 'text' in last ? last.text : '')).toContain('会话已结束')
    expect(String(last && 'text' in last ? last.text : '')).toContain('closed by another client')
  })

  it('缺 reason 时仍写一行通用提示', () => {
    const { set, get, state } = makeStore({ entries: [] })
    handleNotifCore(
      set,
      get,
      { type: 'session_notification', sessionId: 's1' } as WireEvent,
      'session_ended',
      { sessionUpdate: 'session_ended' },
    )
    const last = state().entries[state().entries.length - 1]
    expect(last?.kind).toBe('session_event')
    expect(String(last && 'text' in last ? last.text : '')).toContain('会话已结束')
  })
})
