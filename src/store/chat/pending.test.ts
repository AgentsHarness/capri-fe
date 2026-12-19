// @vitest-environment node
import { runtimeInfo } from '../../test/runtime'
import { afterEach, expect, it, vi } from 'vitest'
import { transport } from '../../api/client'
import type { PendingReq } from '../../api/types'
import type { ChatState, SetState } from './types'
import { runtime } from './globals'
import { pushToast } from '../toast'
import { beginPendingRead, canRespond, partitionPendingRequests, resolvedPatch, watchPending } from './pending'
import { answerPending } from './reply'

vi.mock('../../api/client', () => ({ transport: { status: vi.fn() } }))
vi.mock('../toast', () => {
  const service = { pushToast: vi.fn() }
  return { ...service, toastFor: () => service }
})

const row: PendingReq = {
  method: 'unknown/legacy', requestId: 'r', sessionId: 'opaque', interactionKind: 'editor', receivedAt: 20,
  params: { questions: [{ question: 'edit', options: [] }], prefill: '  draft\n' },
}

function store() {
  const state = {
    sessionId: 'opaque', runtimes: [runtimeInfo('custom', { clientResponse: true })], sessions: [{ sessionId: 'opaque', runtimeId: 'custom' }],
    hostId: 'host', runtimeHost: 'host', conn: 'busy', workspaceEpoch: 3, pending: [], xaiRequests: [row],
  } as unknown as ChatState
  const set: SetState = partial => Object.assign(state, typeof partial === 'function' ? partial(state) : partial)
  return { state, get: () => state, set }
}

afterEach(() => { vi.useRealTimers(); vi.clearAllMocks() })

it('应答要求当前设备显式授权，工具审批关闭时普通对话仍可应答', () => {
  const { state } = store()
  for (const enabled of [undefined, false, true]) {
    state.runtimes = [runtimeInfo('custom', { permissions: false, ...(enabled == null ? {} : { clientResponse: enabled }) })]
    expect(canRespond(state)).toBe(enabled === true)
  }
  for (const patch of [{ runtimeHost: undefined }, { runtimeHost: 'other' }, { selectedHostId: 'another' }, { guestIdentity: {} }, { sessionId: undefined }]) {
    expect(canRespond({ ...state, ...patch } as ChatState)).toBe(false)
  }
})

it('快照保留在途实时新卡，跨会话已解决卡、过期卡和乱序旧快照不能复活', () => {
  const { state, get, set } = store()
  const first = beginPendingRead(get)
  const latest = beginPendingRead(get)
  state.sessionId = 'elsewhere'
  set(resolvedPatch(state, row))
  state.sessionId = row.sessionId
  const fresh = { ...row, requestId: 'new' }
  state.xaiRequests = [fresh]
  const cards = latest([row, fresh, { ...row, requestId: 'expired', deadlineAt: 30 }])
  expect(cards?.xaiRequests).toEqual([expect.objectContaining({ requestId: 'new', method: 'unknown/legacy', interactionKind: 'editor', receivedAt: 20 })])
  expect(first([row])).toBeUndefined()
  expect(partitionPendingRequests([row], undefined, state).xaiRequests).toEqual([])
  expect(partitionPendingRequests([{ ...row, receivedAt: 32 }], 'opaque', state).xaiRequests).toHaveLength(1)
  expect(partitionPendingRequests([{ ...row, interactionKind: 'unknown' }], 'opaque').unsupported).toHaveLength(1)
})

it('按绝对时限移除已超时请求，不触发网络应答', () => {
  vi.useFakeTimers()
  const { state, get, set } = store()
  const live = { ...row, requestId: 'open' }
  state.xaiRequests = [{ ...row, deadlineAt: Date.now() + 250 }, live]
  const stop = watchPending(get, set, () => () => {})
  vi.advanceTimersByTime(249)
  expect(state.xaiRequests).toHaveLength(2)
  expect(pushToast).not.toHaveBeenCalled()
  vi.advanceTimersByTime(1)
  expect(state.xaiRequests).toEqual([live])
  expect(pushToast).toHaveBeenCalledTimes(1)
  stop()
})

it('同一会话复用 requestId 时保留时间戳最新的交互，乱序旧结算无法清除新卡', () => {
  const { state, set } = store()
  const fresh = { ...row, receivedAt: 35, method: 'different/provider' }
  for (const rows of [[row, fresh], [fresh, row]]) {
    const { xaiRequests } = partitionPendingRequests(rows, state.sessionId, state)
    set({ xaiRequests })
    set(resolvedPatch(state, row))
    expect(state.xaiRequests).toEqual([expect.objectContaining(fresh)])
  }
})

it('同卡并发只发一次，网络结果未知时先对账，查不到原卡则停止', async () => {
  const { state, get, set } = store()
  const send = vi.fn().mockRejectedValue(new Error('offline'))
  vi.mocked(transport.status).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce({ hostId: 'host', pendingRequests: [] } as never)
  await Promise.all([answerPending(set, get, row, send), answerPending(set, get, row, send)])
  expect(state.xaiRequests).toHaveLength(1)
  await answerPending(set, get, row, send)
  expect(transport.status).toHaveBeenCalledTimes(2)
  expect(send).toHaveBeenCalledExactlyOnceWith({ requestId: 'r', sessionId: 'opaque', receivedAt: 20, interactionKind: 'editor' })
  expect(state.xaiRequests).toEqual([])
})

it('切走再切回时旧应答不能移除当前视图的新卡', async () => {
  const { state, get, set } = store()
  const answer = answerPending(set, get, row, async () => { runtime.sessionSwitchGen++ })
  state.xaiRequests = [{ ...row, receivedAt: 42 }]
  expect(await answer).toBe(false)
  expect(state.xaiRequests[0].receivedAt).toBe(42)
})
