// @vitest-environment node
import { connectedRuntime } from '../../../test/runtime'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { handleSessionCtrlEvent } from './sessionCtrl'
import { useToastStore } from '../../toast'
import type { AcpEvent } from '../../../api/types'
import type { ChatState, SetState } from '../types'

function makeState(patch: Partial<ChatState> = {}): ChatState {
  return {
    sessionId: 's1',
    cwd: '/w',
    entries: [],
    pending: [],
    xaiRequests: [],
    respondXai: vi.fn().mockResolvedValue(undefined),
    ...patch,
  } as unknown as ChatState
}

function bind(state: ChatState) {
  const set: SetState = (partial) => {
    Object.assign(state, typeof partial === 'function' ? partial(state) : partial)
  }
  return { set, get: () => state }
}

const reqEvent = (params: Record<string, unknown>, topSid?: string): AcpEvent =>
  ({
    type: 'client_request',
    requestId: 'r1',
    method: 'session/request_permission',
    permissionMeta: true, receivedAt: 1, interactionKind: 'permission',
    params: { options: [{ optionId: 'yes' }], ...params },
    ...(topSid ? { sessionId: topSid } : {}),
  }) as unknown as AcpEvent

describe('client_request 会话归属', () => {
  it('Host 先超时时只提示一次，旧卡结算不影响新请求', () => {
    useToastStore.setState({ toasts: [] })
    const state = makeState({ ...connectedRuntime('worker', { clientResponse: true }) })
    const { set, get } = bind(state)
    handleSessionCtrlEvent(set, get, reqEvent({}, 's1'))
    const resolved = { ...state.pending[0], type: 'client_request_resolved' as const, timedOut: true, cancelled: true }
    handleSessionCtrlEvent(set, get, { ...resolved, receivedAt: 2 })
    expect(state.pending).toHaveLength(1)
    expect(useToastStore.getState().toasts).toHaveLength(0)
    handleSessionCtrlEvent(set, get, resolved)
    handleSessionCtrlEvent(set, get, resolved)
    expect(state.pending).toHaveLength(0)
    expect(useToastStore.getState().toasts).toHaveLength(1)
  })

  it('按交互语义渲染并拒绝缺少归属或时间戳的结算', () => {
    const state = makeState({
      ...connectedRuntime('worker', { clientResponse: true }), planMode: true,
    })
    const { set, get } = bind(state)
    const row = { requestId: 'r', sessionId: 's1', receivedAt: 13, interactionKind: 'plan', method: 'provider/approval' }
    handleSessionCtrlEvent(set, get, { ...row, type: 'client_request' })
    expect(state.xaiRequests).toEqual([expect.objectContaining(row)])
    for (const patch of [{ sessionId: undefined }, { receivedAt: undefined }, { receivedAt: 12 }, { interactionKind: 'question' }]) {
      handleSessionCtrlEvent(set, get, { ...row, ...patch, type: 'client_request_resolved', outcome: 'approved' })
      expect(state.planMode).toBe(true)
      expect(state.xaiRequests).toHaveLength(1)
    }
    handleSessionCtrlEvent(set, get, { ...row, type: 'client_request_resolved', outcome: 'approved' })
    expect(state.planMode).toBe(false)
    expect(state.xaiRequests).toEqual([])
  })

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('顶层 sid 是别的会话 → 不画进当前视图', () => {
    const state = makeState()
    const { set, get } = bind(state)
    const handled = handleSessionCtrlEvent(set, get, reqEvent({}, 's2'))
    expect(handled).toBe(true)
    expect(state.pending).toEqual([])
  })

  it('顶层 sid 就是当前会话 → 正常入卡并带上归属', () => {
    const state = makeState()
    const { set, get } = bind(state)
    handleSessionCtrlEvent(set, get, reqEvent({}, 's1'))
    expect(state.pending.map((p) => p.requestId)).toEqual(['r1'])
    expect(state.pending[0]).toMatchObject({ sessionId: 's1' })
  })

  it('归属只认顶层 sid，params 里的同名字段不再参与', () => {
    const state = makeState()
    const { set, get } = bind(state)
    handleSessionCtrlEvent(set, get, reqEvent({ sessionId: 's2' }, 's1'))
    expect(state.pending[0]).toMatchObject({ sessionId: 's1' })
  })

  it('拒绝缺少顶层 sessionId 的请求，即使 params 带有同名字段', () => {
    const state = makeState()
    const { set, get } = bind(state)
    handleSessionCtrlEvent(set, get, reqEvent({ sessionId: 's1' }))
    handleSessionCtrlEvent(set, get, reqEvent({}))
    expect(state.pending).toEqual([])
  })

  it('空状态没有可应答的会话，带或不带 sid 的请求均丢弃', () => {
    const empty = makeState({ sessionId: undefined })
    const a = bind(empty)
    handleSessionCtrlEvent(a.set, a.get, reqEvent({}, 's2'))
    expect(empty.pending).toEqual([])
    handleSessionCtrlEvent(a.set, a.get, reqEvent({ options: [] }))
    expect(empty.pending).toEqual([])
  })

  it('他会话的 x.ai 请求不再被本会话自动拒绝', () => {
    const state = makeState()
    const { set, get } = bind(state)
    handleSessionCtrlEvent(
      set,
      get,
      { type: 'client_request', requestId: 'r9', method: 'x.ai/nope', sessionId: 's2', params: {} } as unknown as AcpEvent,
    )
    expect(state.respondXai).not.toHaveBeenCalled()
    expect(state.xaiRequests).toEqual([])
  })

  it('未知交互不自动应答', () => {
    const state = makeState()
    const { set, get } = bind(state)
    handleSessionCtrlEvent(
      set,
      get,
      { type: 'client_request', requestId: 'r9', sessionId: 's1', method: 'x.ai/nope', receivedAt: 1, interactionKind: 'unknown', params: {} } as unknown as AcpEvent,
    )
    expect(state.respondXai).not.toHaveBeenCalled()
    expect(state.xaiRequests).toEqual([])
  })

  it('透传 host 下发的 receivedAt 时间戳', () => {
    const state = makeState()
    const { set, get } = bind(state)
    handleSessionCtrlEvent(set, get, {
      type: 'client_request',
      requestId: 'r-recv',
      method: 'x.ai/ask_user_question', interactionKind: 'question',
      params: { questions: [{ question: 'Q', options: [] }] },
      sessionId: 's1',
      receivedAt: 1_700_000_000_123,
    } as unknown as AcpEvent)
    expect(state.xaiRequests[0]).toMatchObject({
      requestId: 'r-recv',
      receivedAt: 1_700_000_000_123,
    })
  })
})

describe('访客：卡片不挂载，只重拉只读状态', () => {
  const guestState = (patch: Partial<ChatState> = {}): ChatState =>
    makeState({
      guestIdentity: {
        role: 'guest',
        guest: { id: 'g1', label: '给小王', expiresAt: 0 },
        sessions: [],
      },
      refreshGuestStatus: vi.fn().mockResolvedValue(undefined),
      ...patch,
    } as Partial<ChatState>)

  it('client_request → 不建 pending 卡，只刷新状态', () => {
    const state = guestState()
    const { set, get } = bind(state)
    handleSessionCtrlEvent(set, get, reqEvent({}, 's1'))
    expect(state.pending).toEqual([])
    expect(state.xaiRequests).toEqual([])
    expect(state.refreshGuestStatus).toHaveBeenCalled()
  })

  it('client_request 属于别的会话 → 不刷新本会话状态', () => {
    const state = guestState()
    const { set, get } = bind(state)
    handleSessionCtrlEvent(set, get, reqEvent({}, 's2'))
    expect(state.refreshGuestStatus).not.toHaveBeenCalled()
  })

  it('client_request_resolved → 状态行从「在等」收回', () => {
    const state = guestState()
    const { set, get } = bind(state)
    handleSessionCtrlEvent(set, get, {
      type: 'client_request_resolved',
      requestId: 'r1',
      sessionId: 's1',
    } as AcpEvent)
    expect(state.refreshGuestStatus).toHaveBeenCalled()
  })

  it('管理员壳行为不变：照常入卡、不刷新访客状态', () => {
    const refresh = vi.fn().mockResolvedValue(undefined)
    const state = makeState({ refreshGuestStatus: refresh } as Partial<ChatState>)
    const { set, get } = bind(state)
    handleSessionCtrlEvent(set, get, reqEvent({}, 's1'))
    expect(state.pending.map((p) => p.requestId)).toEqual(['r1'])
    expect(refresh).not.toHaveBeenCalled()
  })
})

describe('client_request_resolved 退出 plan', () => {
  it('另一端批准 exit_plan_mode → 清掉本页 plan 标记', () => {
    const state = makeState({
      planMode: true,
      permissionMode: 'plan',
      xaiRequests: [
        { requestId: 'r2', sessionId: 's1', receivedAt: 1, interactionKind: 'plan', method: 'x.ai/exit_plan_mode', params: {} },
      ],
    })
    const { set, get } = bind(state)
    handleSessionCtrlEvent(set, get, {
      type: 'client_request_resolved',
      requestId: 'r2', sessionId: 's1', receivedAt: 1, interactionKind: 'plan',
      method: 'x.ai/exit_plan_mode',
      outcome: 'approved',
    } as AcpEvent)
    expect(state.planMode).toBe(false)
    expect(state.permissionMode).toBeUndefined()
    expect(state.xaiRequests).toEqual([])
  })

  it('cancelled / 超时不清 plan', () => {
    const state = makeState({
      planMode: true,
      xaiRequests: [
        { requestId: 'r2', sessionId: 's1', receivedAt: 1, interactionKind: 'plan', method: 'x.ai/exit_plan_mode', params: {} },
      ],
    })
    const { set, get } = bind(state)
    handleSessionCtrlEvent(set, get, {
      type: 'client_request_resolved',
      requestId: 'r2', sessionId: 's1', receivedAt: 1, interactionKind: 'plan',
      method: 'x.ai/exit_plan_mode',
      cancelled: true,
    } as AcpEvent)
    expect(state.planMode).toBe(true)
    expect(state.xaiRequests).toEqual([])
  })
})
