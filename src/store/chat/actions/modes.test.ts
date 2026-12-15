// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { modeActions } from './modes'
import { promptRpc } from '../../../api/rpc/prompt'
import type { TransportCore } from '../../../api/transport'
import type { ChatState, SetState } from '../types'

vi.mock('../../../api/client', () => ({
  transport: {
    onEvent: vi.fn(),
    status: vi.fn(async () => ({ hostId: 'h', pendingRequests: [card('r1')] })),
    respondClientRequest: vi.fn().mockResolvedValue(undefined),
    respondPermission: vi.fn().mockResolvedValue(undefined),
    setMode: vi.fn().mockResolvedValue({ ok: true }),
    togglePlanMode: vi.fn().mockResolvedValue({ ok: true }),
  },
}))

vi.mock('../../toast', () => ({
  pushToast: vi.fn(),
}))

vi.mock('../modePersist', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../modePersist')>()),
  bumpReseedGen: vi.fn(() => 1),
  currentReseedGen: vi.fn(() => 1),
  markPlanExitApproved: vi.fn(),
  persistConfirmedPermission: vi.fn(),
}))

vi.mock('../modeApply', () => ({
  ENABLE_ALWAYS_APPROVE_OPTION_ID: '__always_approve__',
  turnOnAlwaysApprove: vi.fn().mockResolvedValue(true),
}))

import { transport } from '../../../api/client'
import { pushToast } from '../../toast'

function makeState(patch: Partial<ChatState> = {}): ChatState {
  return {
    sessionId: 's1', hostId: 'h', runtimeHost: 'h', conn: 'ready',
    cwd: '/w',
    xaiRequests: [],
    pending: [],
    entries: [],
    planMode: false,
    permissionMode: undefined,
    ...patch,
  } as unknown as ChatState
}

function bind(state: ChatState) {
  const set: SetState = (partial) => {
    Object.assign(state, typeof partial === 'function' ? partial(state) : partial)
  }
  return modeActions(set, () => state)
}

const card = (requestId: string, method = 'x.ai/ask_user_question') => ({
  requestId, sessionId: 's1',
  method,
  params: { questions: [] },
})

describe('按所属会话协商应答', () => {
  function fixture(version: number, status = 200) {
    const pending = { ...card('p', 'provider/approval'), permissionMeta: true, interactionKind: 'permission', receivedAt: 21 }
    const state = makeState({
      pending: [pending], runtimeChoice: 'unrelated', sessions: [{ sessionId: 's1', runtimeId: 'owner', cwd: '/w' }],
      runtimes: [
        { id: 'unrelated', name: 'Other', available: true, capabilityVersion: version === 10 ? 9 : 10, capabilities: { clientResponse: true } },
        { id: 'owner', name: 'Owner', available: true, capabilityVersion: version, capabilities: { clientResponse: true } },
      ],
    })
    const requests: { url: string; body: unknown; key?: string }[] = []
    const core = {
      url: (url: string) => url,
      fetch: async (url: string, init: RequestInit, opts: { idempotencyKey: string }) => {
        requests.push({ url, body: JSON.parse(String(init.body)), key: opts.idempotencyKey })
        return Response.json({ ok: status === 200 }, { status })
      },
    } as unknown as TransportCore
    vi.mocked(transport.respondClientRequest).mockImplementation(promptRpc.respondClientRequest.bind(core))
    vi.mocked(transport.respondPermission).mockImplementation(promptRpc.respondPermission.bind(core))
    return { state, requests, actions: bind(state) }
  }

  it('新版和旧版分别原样传递命令范围、拒绝跟进及三元身份', async () => {
    const scope = { commandParts: ['git', 'log'], isGlob: false }
    const identity = { sessionId: 's1', requestId: 'p', receivedAt: 21 }
    const modern = fixture(10)
    await modern.actions.respondPermission('p', 'allow-always-command', false, scope, undefined)
    expect(modern.requests).toEqual([{ url: '/api/client-response', key: expect.any(String), body: {
      ...identity, interactionKind: 'permission', result: { outcome: 'accepted', optionId: 'allow-always-command', scope },
    } }])
    expect(modern.state.pending).toEqual([])
    const followup = fixture(10)
    await followup.actions.respondPermission('p', 'reject-once', true, undefined, 'revise')
    expect(followup.requests[0].body).toEqual({ ...identity, interactionKind: 'permission',
      result: { outcome: 'cancelled', optionId: 'reject-once', followupMessage: 'revise' } })
    const legacy = fixture(9)
    await legacy.actions.respondPermission('p', 'reject-once', true, undefined, 'revise')
    expect(legacy.requests).toEqual([{ url: '/api/permission-response', key: expect.any(String), body: {
      ...identity, optionId: 'reject-once', cancelled: true, followupMessage: 'revise',
    } }])
  })

  it('新版普通权限按选项 ID 提交，专用计划按语义结算', async () => {
    const { state, requests, actions } = fixture(10)
    state.xaiRequests = [
      { ...card('generic', 'other/confirm'), interactionKind: 'permission', receivedAt: 29 },
      { ...card('plan', 'other/plan'), interactionKind: 'plan', receivedAt: 30 },
    ]
    state.planMode = true
    await actions.respondXai('generic', { outcome: 'accepted', optionId: 'yes', answers: { Q: ['Yes'] } })
    await actions.respondXai('plan', { outcome: 'approved' })
    expect(requests.map(r => r.body)).toEqual([
      { sessionId: 's1', requestId: 'generic', receivedAt: 29, interactionKind: 'permission', result: { outcome: 'accepted', optionId: 'yes' } },
      { sessionId: 's1', requestId: 'plan', receivedAt: 30, interactionKind: 'plan', result: { outcome: 'approved' } },
    ])
    expect(state.planMode).toBe(false)
  })

  it('新版应答失败只重试原 URI 和幂等键，缺时间戳或已停用时拒绝发送', async () => {
    const { state, requests, actions } = fixture(10, 422)
    const submit = () => actions.respondPermission('p', 'once', false, undefined, undefined)
    await submit()
    await submit()
    expect(requests).toHaveLength(2)
    expect(requests[0].url).toBe('/api/client-response')
    expect(requests[1]).toEqual(requests[0])
    expect(state.pending).toHaveLength(1)
    state.pending[0].receivedAt = undefined
    await submit()
    state.pending[0].receivedAt = 21
    state.runtimes![1].capabilities.clientResponse = false
    await submit()
    expect(requests).toHaveLength(2)
  })
})

describe('respondXai', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(transport.respondClientRequest as ReturnType<typeof vi.fn>).mockResolvedValue(
      undefined,
    )
  })

  it('成功 → 卡片移除且不弹 toast', async () => {
    const state = makeState({ xaiRequests: [card('r1')] })
    await bind(state).respondXai('r1', { outcome: 'accepted' })
    expect(state.xaiRequests).toEqual([])
    expect(pushToast).not.toHaveBeenCalled()
  })

  it('回执失败（网络抖动 / ok:false）→ 保留卡片可重试 + toast', async () => {
    ;(transport.respondClientRequest as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('client response failed'),
    )
    const state = makeState({ xaiRequests: [card('r1')] })
    await bind(state).respondXai('r1', { outcome: 'accepted' })
    expect(state.xaiRequests.map((r) => r.requestId)).toEqual(['r1'])
    expect(pushToast).toHaveBeenCalledWith(expect.stringContaining('回执发送失败'))
  })

  it('请求已被其他端应答 / 已过期 → 静默清卡（不留僵尸 UI、不弹 toast）', async () => {
    ;(transport.respondClientRequest as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('pending request 不存在或已过期'),
    )
    const state = makeState({ xaiRequests: [card('r1')] })
    await bind(state).respondXai('r1', { outcome: 'accepted' })
    expect(state.xaiRequests).toEqual([])
    expect(pushToast).not.toHaveBeenCalled()
  })

  it('程序化拒绝（显式 error）失败 → 不弹 toast，也保留卡片', async () => {
    ;(transport.respondClientRequest as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('offline'),
    )
    const state = makeState({ xaiRequests: [card('r1')] })
    await bind(state).respondXai('r1', undefined, '前端不支持方法 x.ai/nope')
    expect(pushToast).not.toHaveBeenCalled()
    expect(state.xaiRequests.map((r) => r.requestId)).toEqual(['r1'])
  })

  it('失败 → 不提前退出 plan 模式（回执没送达，agent 仍在 plan 里）', async () => {
    ;(transport.respondClientRequest as ReturnType<typeof vi.fn>).mockRejectedValue(
      new Error('client response failed'),
    )
    const state = makeState({
      planMode: true,
      xaiRequests: [card('r2', 'x.ai/exit_plan_mode')],
    })
    await expect(
      bind(state).respondXai('r2', { outcome: 'approved' }),
    ).resolves.toBeUndefined()
    expect(state.planMode).toBe(true)
  })

  it('成功应答 exit_plan_mode → 清掉本地 plan 标记', async () => {
    const state = makeState({
      planMode: true,
      permissionMode: 'plan',
      xaiRequests: [card('r2', 'x.ai/exit_plan_mode')],
    })
    await bind(state).respondXai('r2', { outcome: 'approved' })
    expect(state.planMode).toBe(false)
    expect(state.permissionMode).toBeUndefined()
  })
})

describe('togglePlanMode & selectMode', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    ;(transport.setMode as ReturnType<typeof vi.fn>).mockResolvedValue({ ok: true })
  })

  it('togglePlanMode: 未在 plan 模式时进入 plan 模式并调用 transport.togglePlanMode', async () => {
    const state = makeState({ planMode: false, showModeBanner: vi.fn() })
    await bind(state).togglePlanMode()
    expect(state.planMode).toBe(true)
    expect(transport.togglePlanMode).toHaveBeenCalledWith('s1')
  })

  it('togglePlanMode: 已在 plan 模式时退出 plan 模式并调用 transport.togglePlanMode', async () => {
    const state = makeState({ planMode: true, showModeBanner: vi.fn() })
    await bind(state).togglePlanMode()
    expect(state.planMode).toBe(false)
    expect(transport.togglePlanMode).toHaveBeenCalledWith('s1')
  })

  it('selectMode: plan 作为独立开关可直接关闭与开启', async () => {
    const state = makeState({ planMode: true, showModeBanner: vi.fn() })
    // 已在 plan 时点 plan -> 关闭
    await bind(state).selectMode('plan')
    expect(state.planMode).toBe(false)

    // 关态再点 plan -> 开启
    await bind(state).selectMode('plan')
    expect(state.planMode).toBe(true)
  })

  it('selectMode: 权限模式切换收敛为 permissionMode（normal / auto / always）', async () => {
    const state = makeState({ planMode: false, showModeBanner: vi.fn() })

    await bind(state).selectMode('auto')
    expect(state.permissionMode).toBe('auto')
    expect(transport.setMode).toHaveBeenCalledWith('auto', 's1')

    await bind(state).selectMode('always-approve')
    expect(state.permissionMode).toBe('always-approve')
    expect(state.statusText).toBe('已切换到 always-approve 模式')

    await bind(state).selectMode('normal')
    expect(state.permissionMode).toBeUndefined()
    expect(transport.setMode).toHaveBeenCalledWith('normal', 's1')
  })

  it('selectMode: plan 与权限叠加，切权限不动 plan', async () => {
    const state = makeState({ planMode: true, showModeBanner: vi.fn() })

    await bind(state).selectMode('auto')
    expect(state.planMode).toBe(true)
    expect(state.permissionMode).toBe('auto')
    expect(state.statusText).toBe('已切换到 plan·auto 模式')

    await bind(state).selectMode('always-approve')
    expect(state.planMode).toBe(true)
    expect(state.permissionMode).toBe('always-approve')
    expect(state.statusText).toBe('已切换到 plan·always-approve 模式')
  })

  it('togglePlanMode: 退出 plan 保留叠加的权限模式', async () => {
    const state = makeState({
      planMode: true,
      permissionMode: 'always-approve',
      showModeBanner: vi.fn(),
    })
    await bind(state).togglePlanMode()
    expect(state.planMode).toBe(false)
    expect(state.permissionMode).toBe('always-approve')
  })

  it('cycleMode: plan·auto → always-approve（离开 plan，权限升到 always）', async () => {
    const state = makeState({
      hostId: 'h', runtimeHost: 'h', conn: 'ready',
      planMode: true,
      permissionMode: 'auto',
      showModeBanner: vi.fn(),
    })
    await bind(state).cycleMode()
    expect(state.planMode).toBe(false)
    expect(state.permissionMode).toBe('always-approve')
    expect(transport.setMode).toHaveBeenNthCalledWith(1, 'default', 's1')
    expect(transport.setMode).toHaveBeenNthCalledWith(2, 'always-approve', 's1')
  })
})
