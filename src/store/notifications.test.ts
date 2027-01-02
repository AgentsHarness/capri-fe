import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AcpEvent } from '../api/types'
import { useChatStore } from './chat'
import { initUiNotifications, resetNotificationsDedupForTest } from './notifications'
import { shouldBrowserNotify, systemNotify } from './notifyConfig'
import { clearRecordedTurnPromptsForTest, recordLocalTurnPrompt } from './notifyFormat'

const eventListeners = vi.hoisted(() => new Set<(ev: AcpEvent) => void>())

vi.mock('../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/client')>()
  return {
    ...actual,
    transport: {
      ...actual.transport,
      getConnectionMode: () => 'local',
      onEvent: (fn: (ev: AcpEvent) => void) => {
        eventListeners.add(fn)
        return () => eventListeners.delete(fn)
      },
      getNotifications: vi.fn(async () => ({
        enabled: false,
        browserEnabled: false,
        serverUrl: '',
        topic: '',
        hasToken: false,
        skipWhenViewing: true,
        events: { approvalRequired: true, turnComplete: true, error: true, taskComplete: true },
        defaultServerUrl: 'https://ntfy.sh',
        defaultServerConfigured: false,
      })),
    },
  }
})

vi.mock('./notifyConfig', () => ({
  shouldBrowserNotify: vi.fn(() => false),
  syncNotifyPrefsFromHub: vi.fn(async () => null),
  systemNotify: vi.fn(() => true),
}))

vi.mock('./settings', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./settings')>()
  return {
    ...actual,
    ensureUiSettings: async () => ({}),
    notificationsSettings: () => ({}),
    onUiSettingsReady: () => {},
  }
})

function emitLive(ev: AcpEvent) {
  for (const fn of eventListeners) fn(ev)
}

/** 一次会话名册行（busy 由 host 的 status.busy 表达）。 */
const row = (sessionId: string, busy: boolean) => ({
  sessionId,
  status: { state: busy ? ('active' as const) : ('idle' as const), busy },
})

beforeAll(() => initUiNotifications())

beforeEach(() => {
  resetNotificationsDedupForTest()
  clearRecordedTurnPromptsForTest()
  vi.mocked(systemNotify).mockClear()
  vi.mocked(shouldBrowserNotify).mockReset().mockReturnValue(false)
})

it('停滞提醒按一次停滞去重，状态恢复后旧通知不能再跳转', async () => {
  const previous = useChatStore.getState()
  const open = vi.fn()
  const stalled = { ...row('stuck', true), cwd: '/w/demo', title: '修构建', stallId: 'one' }
  try {
    vi.mocked(shouldBrowserNotify).mockImplementation((cat) => cat === 'error')
    useChatStore.setState({ hostId: undefined, sessionId: 'other', sessions: [stalled], continueSession: open })
    await Promise.resolve()
    expect(systemNotify).not.toHaveBeenCalled()
    useChatStore.setState({ hostId: 'h' })
    await Promise.resolve()
    expect(systemNotify).toHaveBeenCalledTimes(1)
    expect(systemNotify).toHaveBeenCalledWith(
      'demo 可能已停滞',
      '已 5 分钟没有新进展\n会话：修构建',
      expect.objectContaining({ tag: 'one' }),
    )
    useChatStore.setState({ sessions: [{ ...stalled }] })
    await Promise.resolve()
    expect(systemNotify).toHaveBeenCalledTimes(1)
    const click = vi.mocked(systemNotify).mock.calls[0][2]!.open!
    click()
    expect(open).toHaveBeenCalledWith('stuck', '/w/demo')
    useChatStore.setState({ sessions: [{ ...stalled, stallId: '' }] })
    click()
    expect(open).toHaveBeenCalledTimes(1)
    useChatStore.setState({ sessions: [{ ...stalled, stallId: 'two' }] })
    await Promise.resolve()
    expect(systemNotify).toHaveBeenCalledTimes(2)
  } finally {
    useChatStore.setState(previous)
  }
})

it('回合完成优先展示本轮 Prompt（而非首轮标题），多轮不串台，且 turn_completed+done 去重', () => {
  const previous = useChatStore.getState()
  const open = vi.fn()
  try {
    vi.mocked(shouldBrowserNotify).mockImplementation((cat) => cat === 'turnComplete')
    useChatStore.setState({
      mode: 'hub',
      hostId: 'h1',
      selectedHostId: 'h1',
      hosts: [{ hostId: 'h1', hostName: 'Mac Studio', online: true }],
      sessionId: 'other',
      sessions: [{ sessionId: 's1', title: '第一轮：分析通知架构', cwd: '/Users/benin/ccwork/acp-fe' }],
      continueSession: open,
    } as never)

    // Turn 1: promptText 与标题一致，折叠成单行
    emitLive({
      type: 'turn_completed',
      hostId: 'h1',
      sessionId: 's1',
      promptId: 'p1',
      promptText: '第一轮：分析通知架构',
      stopReason: 'end_turn',
    } as AcpEvent)
    // 同轮的 done 去重
    emitLive({
      type: 'done',
      hostId: 'h1',
      sessionId: 's1',
      promptId: 'p1',
      promptText: '第一轮：分析通知架构',
      stopReason: 'end_turn',
    } as AcpEvent)
    expect(systemNotify).toHaveBeenCalledTimes(1)
    expect(systemNotify).toHaveBeenLastCalledWith(
      'Mac Studio · acp-fe 已完成',
      '第一轮：分析通知架构',
      expect.objectContaining({ tag: 'turn:p1' }),
    )

    // Turn 2: 不同的新 promptId 立刻完成，展示第二轮 Prompt + 会话上下文
    emitLive({
      type: 'turn_completed',
      hostId: 'h1',
      sessionId: 's1',
      promptId: 'p2',
      promptText: '第二轮：把浏览器通知加到设置页',
      stopReason: 'end_turn',
    } as AcpEvent)
    expect(systemNotify).toHaveBeenCalledTimes(2)
    expect(systemNotify).toHaveBeenLastCalledWith(
      'Mac Studio · acp-fe 已完成',
      '第二轮：把浏览器通知加到设置页\n会话：第一轮：分析通知架构',
      expect.objectContaining({ tag: 'turn:p2' }),
    )

    // 点击通知跳转到对应会话
    vi.mocked(systemNotify).mock.calls[1][2]!.open?.()
    expect(open).toHaveBeenCalledWith('s1', '/Users/benin/ccwork/acp-fe')

    // 取消的回合不通知
    emitLive({
      type: 'done',
      hostId: 'h1',
      sessionId: 's1',
      promptId: 'p3',
      promptText: '取消的轮次',
      stopReason: 'cancelled',
    } as AcpEvent)
    expect(systemNotify).toHaveBeenCalledTimes(2)
  } finally {
    useChatStore.setState(previous)
  }
})

it('审批与提问（含后台会话与问题卡片）统一按审批开关通知并附带当前任务上下文', () => {
  const previous = useChatStore.getState()
  try {
    vi.mocked(shouldBrowserNotify).mockImplementation((cat) => cat === 'approvalRequired')
    useChatStore.setState({
      mode: 'local',
      conn: 'ready',
      hostId: 'h1',
      runtimeHost: 'h1',
      sessionId: 'cur',
      sessions: [{ sessionId: 'bg', title: '旧标题', cwd: '/work/acp-hub', runtimeId: 'custom' }],
      runtimes: [{ id: 'custom', name: 'Worker', available: true, capabilityVersion: 10, capabilities: { clientResponse: true } }],
    } as never)
    recordLocalTurnPrompt('h1', 'bg', 'p2', '修复推送权限校验')

    emitLive({
      type: 'client_request',
      hostId: 'h1',
      sessionId: 'bg',
      requestId: 'req-1',
      interactionKind: 'permission',
      params: { toolCall: { title: 'Bash', rawInput: { command: 'go test ./...' } } },
    } as unknown as AcpEvent)
    // 同 requestId 去重
    emitLive({
      type: 'client_request',
      hostId: 'h1',
      sessionId: 'bg',
      requestId: 'req-1',
      interactionKind: 'permission',
      params: { toolCall: { title: 'Bash', rawInput: { command: 'go test ./...' } } },
    } as unknown as AcpEvent)
    expect(systemNotify).toHaveBeenCalledTimes(1)
    expect(systemNotify).toHaveBeenLastCalledWith(
      'acp-hub 需要审批',
      'Bash: go test ./...\n当前：修复推送权限校验',
      expect.objectContaining({ tag: 'req:req-1' }),
    )

    // 提问类请求也应提醒
    emitLive({
      type: 'client_request',
      hostId: 'h1',
      sessionId: 'bg',
      requestId: 'req-2',
      interactionKind: 'question',
      params: { questions: [{ question: '是否同时发布新版本？' }] },
    } as unknown as AcpEvent)
    expect(systemNotify).toHaveBeenCalledTimes(2)
    expect(systemNotify).toHaveBeenLastCalledWith(
      'acp-hub 需要回复',
      '是否同时发布新版本？\n当前：修复推送权限校验',
      expect.objectContaining({ tag: 'req:req-2' }),
    )
  } finally {
    useChatStore.setState(previous)
  }
})

it('执行错误与配对的失败 turn_completed 去重，后台任务完成按 taskComplete 通知', () => {
  const previous = useChatStore.getState()
  try {
    vi.mocked(shouldBrowserNotify).mockImplementation((cat) => cat === 'error' || cat === 'taskComplete')
    useChatStore.setState({
      mode: 'local',
      hostId: 'h1',
      sessionId: 's1',
      sessions: [{ sessionId: 's1', title: '部署脚本', cwd: '/work/capri' }],
    } as never)

    emitLive({ type: 'error', hostId: 'h1', sessionId: 's1', message: 'model 500' } as AcpEvent)
    emitLive({
      type: 'turn_completed',
      hostId: 'h1',
      sessionId: 's1',
      promptId: 'p-err',
      stopReason: 'error',
      agentResult: 'model 500',
    } as AcpEvent)
    expect(systemNotify).toHaveBeenCalledTimes(1)
    expect(systemNotify).toHaveBeenLastCalledWith(
      'capri 执行出错',
      'model 500\n会话：部署脚本',
      expect.anything(),
    )

    emitLive({
      type: 'task_completed',
      hostId: 'h1',
      sessionId: 's1',
      taskId: 't-1',
      title: 'pnpm build',
      failed: true,
    } as unknown as AcpEvent)
    expect(systemNotify).toHaveBeenCalledTimes(2)
    expect(systemNotify).toHaveBeenLastCalledWith(
      'capri 后台任务失败',
      'pnpm build\n会话：部署脚本',
      expect.objectContaining({ tag: 'task:t-1' }),
    )
  } finally {
    useChatStore.setState(previous)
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
    expect(useChatStore.getState().completedNotices.cur).toBeUndefined()
    expect(document.title).toBe('[空闲] Agents Harness')

    useChatStore.setState({ sessionId: 'other' } as never)
    expect(document.title).toBe('[空闲] Agents Harness')
  })
})
