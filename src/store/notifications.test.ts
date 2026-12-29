import { beforeAll, describe, expect, it, vi } from 'vitest'
import { useChatStore } from './chat'
import { initUiNotifications } from './notifications'
import { shouldNotify, systemNotify } from './notifyConfig'

vi.mock('./notifyConfig', () => ({ shouldNotify: vi.fn(), systemNotify: vi.fn(() => true) }))

// 标题 / 通知配置按默认值走：settings 的 HTTP 拉取与本测试无关（其余
// 导出保持真实实现——store 的其它模块也从这里读密度等偏好）。
vi.mock('./settings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./settings')>()
  return {
    ...actual,
    ensureUiSettings: async () => ({}),
    notificationsSettings: () => ({}),
    onUiSettingsReady: () => {},
  }
})

/** 一次会话名册行（busy 由 host 的 status.busy 表达）。 */
const row = (sessionId: string, busy: boolean) => ({
  sessionId,
  status: { state: busy ? ('active' as const) : ('idle' as const), busy },
})

// 订阅只装一次（inited 保护），与 App 挂载时同款。
beforeAll(() => initUiNotifications())

it('停滞提醒按一次停滞去重，状态恢复后旧通知不能再跳转', async () => {
  const previous = useChatStore.getState()
  const open = vi.fn()
  const stalled = { ...row('stuck', true), cwd: '/w', stallId: 'one' }
  try {
    vi.mocked(systemNotify).mockClear()
    vi.mocked(shouldNotify).mockImplementation(event => event === 'turn_stalled')
    useChatStore.setState({ hostId: undefined, sessionId: 'other', sessions: [stalled], continueSession: open })
    await Promise.resolve()
    expect(systemNotify).not.toHaveBeenCalled()
    useChatStore.setState({ hostId: 'h' })
    await Promise.resolve()
    expect(systemNotify).toHaveBeenCalledTimes(1)
    useChatStore.setState({ sessions: [{ ...stalled }] })
    await Promise.resolve()
    expect(systemNotify).toHaveBeenCalledTimes(1)
    const click = vi.mocked(systemNotify).mock.calls[0][2]!.open
    click()
    expect(open).toHaveBeenCalledWith('stuck', '/w')
    useChatStore.setState({ sessions: [{ ...stalled, stallId: '' }] })
    click()
    expect(open).toHaveBeenCalledTimes(1)
    useChatStore.setState({ sessions: [{ ...stalled, stallId: 'two' }] })
    await Promise.resolve()
    expect(systemNotify).toHaveBeenCalledTimes(2)
  } finally {
    useChatStore.setState(previous)
    vi.mocked(systemNotify).mockClear()
    vi.mocked(shouldNotify).mockReset()
  }
})

it('普通权限和范围审批按会话与收到时间去重，遵循通知设置并排除普通问题', async () => {
  const req = { sessionId: 's', requestId: 'r', method: 'provider/confirm', receivedAt: 5,
    interactionKind: 'permission', params: { questions: [{ question: 'run', options: [{ label: 'Yes' }, { label: 'No' }] }] } }
  const previous = useChatStore.getState()
  try {
    vi.mocked(shouldNotify).mockReturnValue(false)
    useChatStore.setState({
      conn: 'ready', sessionId: 's', hostId: 'h', runtimeHost: 'h', sessions: [{ sessionId: 's', runtimeId: 'custom' }],
      runtimes: [{ id: 'custom', name: 'Worker', available: true, capabilityVersion: 10, capabilities: { clientResponse: true } }],
      pending: [], xaiRequests: [req],
    })
    await Promise.resolve()
    expect(systemNotify).not.toHaveBeenCalled()
    vi.mocked(shouldNotify).mockImplementation(event => event === 'approval_required')
    useChatStore.setState({ xaiRequests: [{ ...req, interactionKind: 'question' }] })
    await Promise.resolve()
    expect(systemNotify).not.toHaveBeenCalled()
    useChatStore.setState({ xaiRequests: [req] })
    useChatStore.setState({ xaiRequests: [{ ...req }] })
    await Promise.resolve()
    expect(systemNotify).toHaveBeenCalledExactlyOnceWith(expect.stringContaining('Worker'), 'Yes / No')
    useChatStore.setState({ xaiRequests: [], pending: [{ ...req, receivedAt: 6, permissionMeta: true, params: { options: [{ name: 'Once' }] } }] })
    await Promise.resolve()
    expect(systemNotify).toHaveBeenCalledTimes(2)
    expect(systemNotify).toHaveBeenLastCalledWith(expect.stringContaining('Worker'), 'Once')
  } finally {
    useChatStore.setState(previous)
    vi.mocked(shouldNotify).mockReset()
  }
})

describe('完成提醒：sessions 状态转移的统一订阅', () => {
  it('两台设备会话同名时，不把切换前尚未派发的完成提醒写到下一台设备', async () => {
    const original = useChatStore.getState()
    try {
      useChatStore.setState({ hostId: 'one', sessions: [row('shared', true)], completedNotices: {} })
      useChatStore.setState({ sessions: [row('shared', false)] })
      useChatStore.setState({ hostId: 'two', sessions: [row('shared', true)] })
      await Promise.resolve()
      expect(useChatStore.getState().completedNotices).toEqual({})
    } finally {
      useChatStore.setState(original)
    }
  })

  it('busy true → false 的会话各记一次完成（当前会话除外）', async () => {
    useChatStore.setState({
      sessionId: 'cur',
      completedNotices: {},
      sessions: [row('cur', true), row('other', true)],
    } as never)

    useChatStore.setState({
      sessions: [row('cur', false), row('other', false), row('fresh', false)],
    } as never)
    await Promise.resolve()

    const notices = useChatStore.getState().completedNotices
    expect(Object.keys(notices)).toEqual(['other'])
  })

  it('没有 busy → idle 转移时不再新增提醒', async () => {
    useChatStore.setState({
      sessionId: 'cur',
      completedNotices: {},
      sessions: [row('cur', false), row('other', false)],
    } as never)
    useChatStore.setState({
      sessions: [row('cur', true), row('other', false)],
    } as never)
    await Promise.resolve()
    expect(useChatStore.getState().completedNotices).toEqual({})
  })

  it('会话从名册消失不算完成', async () => {
    useChatStore.setState({
      sessionId: 'cur',
      completedNotices: {},
      sessions: [row('gone', true)],
    } as never)
    useChatStore.setState({ sessions: [row('cur', false)] } as never)
    await Promise.resolve()
    expect(useChatStore.getState().completedNotices).toEqual({})
  })
})

describe('浏览器标题的已完成计数', () => {
  it('后台任务和新回合同时存在时同一会话只计一次，最后一个任务结束后归零', () => {
    const active = { ...row('cur', false), bgRunning: 2 }
    useChatStore.setState({ sessionId: 'cur', conn: 'busy', sessions: [active], completedNotices: {} })
    expect(document.title).toBe('[1 思考中] Agents Harness')
    useChatStore.setState({ conn: 'ready', sessions: [active, { ...row('other', false), bgRunning: 1 }] })
    expect(document.title).toBe('[2 思考中] Agents Harness')
    useChatStore.setState({ sessions: [{ ...active, bgRunning: 0 }] })
    expect(document.title).toBe('[空闲] Agents Harness')
  })

  it('当前会话跑完不留"待查看"记录，切走后标题仍是空闲', async () => {
    useChatStore.setState({
      sessionId: 'cur',
      completedNotices: {},
      sessions: [row('cur', true)],
    } as never)
    useChatStore.setState({ sessions: [row('cur', false)] } as never)
    await Promise.resolve()
    // 当前会话的完成：用户已经看到，不记完成记录。
    expect(useChatStore.getState().completedNotices.cur).toBeUndefined()
    expect(document.title).toBe('[空闲] Agents Harness')

    // 切到别的会话后，不应凭空出现"已完成"。
    useChatStore.setState({ sessionId: 'other' } as never)
    expect(document.title).toBe('[空闲] Agents Harness')
  })
})
