import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { useModeMenu } from './useModeMenu'
import { useChatStore } from '../../store/chat'
import { connectedRuntime } from '../../test/runtime'
import { transport } from '../../api/client'

vi.mock('../../api/client', () => ({
  transport: {
    onEvent: vi.fn(),
    runtimeModes: vi.fn(),
    setRuntimeMode: vi.fn(),
    providers: {
      grok: {
        setMode: vi.fn(async () => ({ ok: true })),
        togglePlanMode: vi.fn(async () => ({ ok: true })),
        permissionsReset: vi.fn(async () => {}),
      },
    },
  },
}))

beforeEach(() => {
  useChatStore.setState({
    planMode: false,
    permissionMode: undefined,
  })
})

/**
 * 底栏要两种写法：完整名（宽裕时显示，与 TUI 的 always-approve 一致）和
 * 短名（实测放不下时退回）。两者的选取归 composer/useFittedModeLabel.ts，
 * 这里只管名字本身对得上。
 */
describe('useModeMenu 模式标签', () => {
  const labels = () => {
    const { currentModeLabel, currentModeShortLabel } = renderHook(() =>
      useModeMenu(),
    ).result.current
    return `${currentModeLabel}|${currentModeShortLabel}`
  }

  it('always-approve（规范值）', () => {
    useChatStore.setState({ permissionMode: 'always-approve' })
    expect(labels()).toBe('always-approve|always')
  })

  it('always-approve 的 wire 别名同样归一', () => {
    useChatStore.setState({ permissionMode: 'always_approve' })
    expect(labels()).toBe('always-approve|always')
    useChatStore.setState({ permissionMode: 'yolo' })
    expect(labels()).toBe('always-approve|always')
  })

  it('auto / normal 两种写法相同，不会被缩写', () => {
    useChatStore.setState({ permissionMode: 'auto' })
    expect(labels()).toBe('帮我审批|帮我审批')
    useChatStore.setState({ permissionMode: undefined })
    expect(labels()).toBe('normal|normal')
    useChatStore.setState({ permissionMode: 'ask' })
    expect(labels()).toBe('normal|normal')
  })

  it('plan 叠加：完整名 plan·always-approve，短名 plan·always', () => {
    useChatStore.setState({ planMode: true, permissionMode: 'always-approve' })
    expect(labels()).toBe('plan·always-approve|plan·always')
    useChatStore.setState({ planMode: true, permissionMode: 'auto' })
    expect(labels()).toBe('plan·帮我审批|plan·帮我审批')
  })

  it('plan + 无附加权限：两种写法都是 plan', () => {
    useChatStore.setState({ planMode: true, permissionMode: undefined })
    expect(labels()).toBe('plan|plan')
  })
})

describe('useModeMenu Plan 开关二次点击关闭', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useChatStore.setState({
      ...connectedRuntime('grok', { permissions: true, 'grok.mode': true }),
      sessionId: 'grok-s1',
      cwd: '/project',
      conn: 'ready',
      planMode: false,
      permissionMode: undefined,
      pendingMode: undefined,
      runtimeModeSnapshot: undefined,
      modelDeferred: false,
      modeWriting: undefined,
      modelWriting: undefined,
    })
  })

  it('Grok 活动会话点击 Plan 开启后再点一次可关闭', async () => {
    const { result } = renderHook(() => useModeMenu())
    expect(result.current.hasPlan).toBe(true)
    expect(result.current.inPlan).toBe(false)

    await act(async () => {
      result.current.togglePlan()
    })
    expect(result.current.inPlan).toBe(true)
    expect(useChatStore.getState().planMode).toBe(true)

    await act(async () => {
      result.current.togglePlan()
    })
    expect(result.current.inPlan).toBe(false)
    expect(useChatStore.getState().planMode).toBe(false)
    expect(transport.providers.grok.togglePlanMode).toHaveBeenCalledTimes(2)
  })

  it('sessionModes 运行时切换 Plan 依据当前展示态反转（非停留在旧 state）', async () => {
    useChatStore.setState({
      ...connectedRuntime('codex', { sessionModes: true, permissions: true, deferModelPreview: true }),
      sessionId: undefined,
      emptyCwd: '/project',
      pendingMode: undefined,
    })
    vi.mocked(transport.runtimeModes).mockResolvedValue({
      permission: 'workspace-write',
      plan: false,
      options: [{ value: 'workspace-write', name: 'Workspace Write' }],
    })
    const { result } = renderHook(() => useModeMenu())
    act(() => { result.current.setModeOpen(true) })
    await waitFor(() => expect(result.current.hasPlan).toBe(true))
    expect(result.current.inPlan).toBe(false)

    await act(async () => { result.current.togglePlan() })
    expect(result.current.inPlan).toBe(true)

    await act(async () => { result.current.togglePlan() })
    expect(result.current.inPlan).toBe(false)
  })
})
