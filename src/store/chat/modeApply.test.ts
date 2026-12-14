// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  applyModeFlags,
  extractModeFlags,
  sessionModesPatch,
  turnOnAlwaysApprove,
} from './modeApply'
import { transport } from '../../api/client'
import {
  markPlanExitApproved,
  resetPlanExitApprovedForTest,
} from './modePersist'
import type { ChatState, SetState } from './types'

vi.mock('../../api/client', () => ({
  transport: { setMode: vi.fn() },
}))

function makeStore(initial: Partial<ChatState> = {}) {
  let state = {
    planMode: false,
    permissionMode: undefined,
    ...initial,
  } as ChatState
  const set: SetState = (partial) => {
    Object.assign(state, typeof partial === 'function' ? partial(state) : partial)
  }
  return { state: () => state, set }
}

describe('extractModeFlags — currentModeId 驱动 plan', () => {
  it('plan → planMode true', () => {
    expect(extractModeFlags({ currentModeId: 'plan' })).toEqual({ planMode: true })
  })

  it('default / ask / 未知 id 都是非 plan（对齐 TUI SessionMode::from_id）', () => {
    expect(extractModeFlags({ currentModeId: 'default' })).toEqual({ planMode: false })
    expect(extractModeFlags({ currentModeId: 'ask' })).toEqual({ planMode: false })
    expect(extractModeFlags({ currentModeId: 'browser_use' })).toEqual({ planMode: false })
  })

  it('auto / always-approve 同时恢复规范权限值', () => {
    expect(extractModeFlags({ currentModeId: 'auto' })).toEqual({
      planMode: false,
      permissionMode: 'auto',
    })
    expect(extractModeFlags({ currentModeId: 'always-approve' })).toEqual({
      planMode: false,
      permissionMode: 'always-approve',
    })
    expect(extractModeFlags({ currentModeId: 'yolo' })).toEqual({
      planMode: false,
      permissionMode: 'always-approve',
    })
  })
})

describe('extractModeFlags — 权限拼写归一', () => {
  it("permissionMode:'plan' 只作 plan 信号，不进入权限值", () => {
    expect(extractModeFlags({ permission_mode: 'plan' })).toEqual({ planMode: true })
  })

  it('旧 yolo/auto 布尔归一到单一 permissionMode', () => {
    expect(extractModeFlags({ yolo_mode: true })).toEqual({
      permissionMode: 'always-approve',
    })
    expect(extractModeFlags({ auto_mode: true })).toEqual({ permissionMode: 'auto' })
    expect(extractModeFlags({ yolo_mode: true, auto_mode: true })).toEqual({
      permissionMode: 'always-approve',
    })
    expect(extractModeFlags({ auto_mode: false, yolo_mode: false })).toEqual({
      permissionMode: 'ask',
    })
  })

  it('权限值与布尔冲突时保持旧展示优先级', () => {
    // yolo 布尔 > always-approve > auto 布尔 > auto
    expect(extractModeFlags({ permission_mode: 'ask', yolo_mode: true })).toEqual({
      planMode: false,
      permissionMode: 'always-approve',
    })
    expect(
      extractModeFlags({ permission_mode: 'always-approve', yolo_mode: false }),
    ).toEqual({ planMode: false, permissionMode: 'always-approve' })
    expect(extractModeFlags({ permission_mode: 'auto', auto_mode: false })).toEqual({
      planMode: false,
      permissionMode: 'auto',
    })
  })

  it('always_approve / normal / default 别名归一', () => {
    expect(extractModeFlags({ permission_mode: 'always_approve' })).toEqual({
      planMode: false,
      permissionMode: 'always-approve',
    })
    expect(extractModeFlags({ permission_mode: 'normal' })).toEqual({
      planMode: false,
      permissionMode: 'ask',
    })
    expect(extractModeFlags({ permission_mode: 'default' })).toEqual({
      planMode: false,
      permissionMode: 'ask',
    })
  })

  it('未知 permission id 不覆盖已有权限（只认协议的规范拼写）', () => {
    expect(extractModeFlags({ permission_mode: 'browser_use' })).toBeNull()
  })
})

describe('sessionModesPatch — 模型进出 plan', () => {
  beforeEach(() => {
    resetPlanExitApprovedForTest()
  })

  it('currentModeId plan → 当前会话 planMode true', () => {
    const store = makeStore()
    expect(sessionModesPatch(store.state, { currentModeId: 'plan' })).toEqual({
      planMode: true,
    })
  })

  it('currentModeId default → planMode false，并清掉残留的 legacy permissionMode plan', () => {
    const store = makeStore({ permissionMode: 'plan', planMode: true })
    const patch = sessionModesPatch(store.state, { currentModeId: 'default' })
    expect(patch).toMatchObject({ planMode: false, permissionMode: undefined })
  })

  it('exit_plan_mode 宽限内丢掉迟到的 plan-ON，避免 composer 被顶回', () => {
    markPlanExitApproved()
    const store = makeStore({ planMode: false })
    expect(sessionModesPatch(store.state, { currentModeId: 'plan' })).toBeNull()
  })
})

describe('applyModeFlags — 权限广播缺键合并', () => {
  beforeEach(() => {
    resetPlanExitApprovedForTest()
  })

  it('只有 permission_mode:ask 时清到 ask', () => {
    const store = makeStore({ permissionMode: 'always-approve' })
    applyModeFlags(store.set, { permission_mode: 'ask' })
    expect(store.state().permissionMode).toBe('ask')
  })

  it('显式 yolo_mode 优先于 permission_mode 推导', () => {
    const store = makeStore({ permissionMode: 'ask' })
    applyModeFlags(store.set, { permission_mode: 'ask', yolo_mode: true })
    expect(store.state().permissionMode).toBe('always-approve')
  })

  it('leave-auto（auto_mode:false + permission_mode:ask）保住 always-approve', () => {
    const store = makeStore({ permissionMode: 'always-approve' })
    applyModeFlags(store.set, { auto_mode: false, permission_mode: 'ask' })
    expect(store.state().permissionMode).toBe('always-approve')
  })

  it('leave-auto 在 auto 上则清到 ask', () => {
    const store = makeStore({ permissionMode: 'auto' })
    applyModeFlags(store.set, { auto_mode: false, permission_mode: 'ask' })
    expect(store.state().permissionMode).toBe('ask')
  })

  it('缺 permission 时不清 always：单发 auto_mode:false 不影响 always', () => {
    const store = makeStore({ permissionMode: 'always-approve' })
    applyModeFlags(store.set, { auto_mode: false })
    expect(store.state().permissionMode).toBe('always-approve')
  })

  it('单发 auto_mode:false 在 auto 上清到 ask', () => {
    const store = makeStore({ permissionMode: 'auto' })
    applyModeFlags(store.set, { auto_mode: false })
    expect(store.state().permissionMode).toBe('ask')
  })

  it('单发 yolo_mode:false 只关 always，不误伤 auto', () => {
    const auto = makeStore({ permissionMode: 'auto' })
    applyModeFlags(auto.set, { yolo_mode: false })
    expect(auto.state().permissionMode).toBe('auto')

    const always = makeStore({ permissionMode: 'always-approve' })
    applyModeFlags(always.set, { yolo_mode: false })
    expect(always.state().permissionMode).toBe('ask')
  })

  it('plan 信号与权限叠加：permission_mode:plan 不动当前权限', () => {
    const store = makeStore({ permissionMode: 'auto' })
    applyModeFlags(store.set, { permission_mode: 'plan' })
    expect(store.state().planMode).toBe(true)
    expect(store.state().permissionMode).toBe('auto')
  })

  it('plan + yolo 同时到达：plan ON 且权限升到 always', () => {
    const store = makeStore({ permissionMode: 'ask' })
    applyModeFlags(store.set, { permission_mode: 'plan', yolo_mode: true })
    expect(store.state().planMode).toBe(true)
    expect(store.state().permissionMode).toBe('always-approve')
  })

  it('宽限内迟到的 plan 被丢掉，但同包的权限信号仍生效', () => {
    markPlanExitApproved()
    const store = makeStore({ permissionMode: 'ask' })
    applyModeFlags(store.set, { permission_mode: 'plan', auto_mode: true })
    expect(store.state().planMode).toBe(false)
    expect(store.state().permissionMode).toBe('auto')
  })

  it('宽限内纯 plan 广播不改 plan 也不改权限', () => {
    markPlanExitApproved()
    const store = makeStore({ permissionMode: 'auto' })
    applyModeFlags(store.set, { permission_mode: 'plan' })
    expect(store.state().planMode).toBe(false)
    expect(store.state().permissionMode).toBe('auto')
  })

  it('无权限/plan 字段的载荷不写 store', () => {
    const store = makeStore({ permissionMode: 'always-approve' })
    applyModeFlags(store.set, { sessionId: 's1' })
    expect(store.state().permissionMode).toBe('always-approve')
    expect(store.state().planMode).toBe(false)
  })
})

describe('turnOnAlwaysApprove — host 版本回退链', () => {
  beforeEach(() => {
    vi.mocked(transport.setMode).mockReset()
  })

  it('always-approve 拼法被拒后继续尝试 always_approve，并保留 plan', async () => {
    vi.mocked(transport.setMode)
      .mockRejectedValueOnce(Object.assign(new Error('old host'), { httpStatus: 400 }))
      .mockResolvedValueOnce(undefined)

    const store = makeStore({ planMode: true, permissionMode: 'ask' })
    await expect(turnOnAlwaysApprove(store.set, true, 's1')).resolves.toBe(true)
    expect(vi.mocked(transport.setMode).mock.calls.map(([mode]) => mode)).toEqual([
      'always-approve',
      'always_approve',
    ])
    expect(store.state().planMode).toBe(true)
    expect(store.state().permissionMode).toBe('always-approve')
    expect(store.state().statusText).toBe('已切换到 plan·always-approve 模式')
  })

  it('三个 mode id 全部失败 → false', async () => {
    vi.mocked(transport.setMode).mockRejectedValue(Object.assign(new Error('unsupported'), { httpStatus: 400 }))

    const store = makeStore()
    await expect(turnOnAlwaysApprove(store.set, false, 's1')).resolves.toBe(false)
    expect(vi.mocked(transport.setMode).mock.calls.map(([mode]) => mode)).toEqual([
      'always-approve',
      'always_approve',
      'yolo',
    ])
  })
})

it('模式结果未知时保留原权限，不改请求体重试', async () => {
  vi.mocked(transport.setMode).mockReset().mockRejectedValue(new Error('timeout'))
  const store = makeStore({ permissionMode: 'ask' })
  await expect(turnOnAlwaysApprove(store.set, false, 's1')).rejects.toThrow('timeout')
  expect(transport.setMode).toHaveBeenCalledTimes(1)
  expect(store.state().permissionMode).toBe('ask')
})
