import { connectedRuntime, runtimeInfo } from '../../test/runtime'
import { CAPABILITY_VERSION } from '../../api/types/session.generated'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { Composer } from './Composer'
import { useChatStore } from '../../store/chat'
import { setPromptAccount } from '../../store/chat/localPrompts'
import { sessionInUse, workspaceScope } from '../../store/chat/workspace'
import { usePins } from '../../store/historyPins'
import { watchNativePreferences } from '../../store/chat/nativePreferences'
import { useUiStore } from '../../store/ui'
import { useThemeStore } from '../../store/theme'
import { usePromptQueue } from '../../store/promptQueue'
import { pushToast } from '../../store/toast'
import { applyUiSettings } from '../../store/settings'
import { transport } from '../../api/client'

vi.mock('../../api/client', () => ({
  transport: {
    prefsOrigin: () => '',
    prompt: vi.fn(async () => {}),
    newSession: vi.fn(),
    runtimeModels: vi.fn(async () => ({ availableModels: [] })),
    runtimeModes: vi.fn(async () => ({ permission: 'read-only', options: [] })),
    setRuntimeMode: vi.fn(),
    gitInfo: vi.fn(),
    sessionResume: vi.fn(),
    sessionStats: vi.fn(),
    loadSessionHistory: vi.fn(),
    goalStatus: vi.fn().mockResolvedValue({ goal: null }),
    queueStatus: vi.fn(),
    status: vi.fn(),
    onEvent: vi.fn(() => () => {}),
    getConnectionMode: vi.fn(() => 'local'),
    isLocalDirect: vi.fn(() => false),
    lastLiveEventAt: vi.fn(() => undefined),
    listHosts: vi.fn(async () => ({ hosts: [] })),
    providers: {
      grok: { extensions: vi.fn(async () => ({ skills: [] })) },
      codex: { native: vi.fn(async () => ({})) },
    },
    queueInterject: vi.fn(async () => {}),
    interject: vi.fn(async () => {}),
  },
}))

vi.mock('../../store/toast', () => {
  const service = {
    pushToast: vi.fn(),
    dismissToast: vi.fn(),
  }
  return { ...service, toastFor: () => service }
})

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn()
})

afterAll(() => {
  // @ts-expect-error cleanup mock
  delete Element.prototype.scrollIntoView
})

describe('Codex 输入预测', () => {
  const initial = useChatStore.getState()
  const { handleEvent } = initial
  const predict = transport.providers.codex.native
  beforeEach(() => {
    vi.clearAllMocks()
    useChatStore.setState({
      ...connectedRuntime('codex', { 'codex.turns': true, 'codex.turns.manage': true }),
      sessionId: 's', cwd: '/repo', conn: 'busy', currentPromptId: 'p', turnStartedAt: Date.now(),
      entries: [{ id: 'a', kind: 'assistant', text: '要运行测试吗？', streaming: true }],
      refreshSessionStats: vi.fn(),
    })
  })
  afterEach(() => useChatStore.setState(initial, true))

  function finish() {
    act(() => {
      handleEvent({ type: 'turn_completed', sessionId: 's', predictionTurnId: 't', stopReason: 'end_turn', update: { prompt_id: 'p' } })
      handleEvent({ type: 'done', sessionId: 's', stopReason: 'end_turn', meta: { promptId: 'p' } })
    })
  }
  function suggest(sourceTurnId = 't', sessionId = 's') {
    act(() => handleEvent({ type: 'follow_ups', sessionId, params: { sourceTurnId, prediction: '运行测试' } }))
  }

  it.each(['Tab', 'ArrowRight', 'Enter'])('只采纳同一会话同一轮的预测，%s 填入后可编辑', async key => {
    render(<Composer />)
    const input = screen.getByRole('textbox')
    finish()
    await waitFor(() => expect(predict).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ action: 'prediction' }), { cwd: '/repo', sessionId: 's' }, { sourceTurnId: 't' }, undefined))
    suggest('old')
    suggest('t', 'other')
    expect(screen.queryByRole('button', { name: '填入预测' })).toBeNull()
    suggest()
    expect(input).toHaveValue('')
    fireEvent.keyDown(input, { key, isComposing: true })
    fireEvent.keyDown(input, { key, keyCode: 229 })
    fireEvent.keyDown(input, { key, repeat: true })
    expect(input).toHaveValue('')
    fireEvent.keyDown(input, { key })
    fireEvent.keyDown(input, { key, repeat: true })
    expect(input).toHaveValue('运行测试')
    expect(transport.prompt).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: '运行测试并汇报结果' } })
    expect(input).toHaveValue('运行测试并汇报结果')
    expect(screen.queryByRole('button', { name: '填入预测' })).toBeNull()
  })

  it('Esc 忽略预测后，重复通知不会把它重新显示出来', () => {
    render(<Composer />)
    const input = screen.getByRole('textbox')
    finish()
    suggest()
    expect(screen.getByRole('button', { name: '填入预测' })).toBeVisible()
    fireEvent.keyDown(input, { key: 'Escape' })
    suggest()
    expect(screen.queryByRole('button', { name: '填入预测' })).toBeNull()
    expect(input).toHaveValue('')
    expect(predict).not.toHaveBeenCalled()
  })

  it('草稿和输入法组合期间隐藏预测，清空后复用同一轮的结果', async () => {
    render(<Composer />)
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '保留草稿' } })
    finish()
    await waitFor(() => expect(predict).toHaveBeenCalledTimes(1))
    suggest()
    expect(input).toHaveValue('保留草稿')
    expect(screen.queryByRole('button', { name: '填入预测' })).toBeNull()
    fireEvent.change(input, { target: { value: '' } })
    expect(input).toHaveAttribute('placeholder', '运行测试')
    fireEvent.compositionStart(input)
    expect(screen.queryByRole('button', { name: '填入预测' })).toBeNull()
    fireEvent.compositionEnd(input)
    fireEvent.click(screen.getByRole('button', { name: '填入预测' }))
    expect(input).toHaveValue('运行测试')
    expect(predict).toHaveBeenCalledTimes(1)
  })
})

describe('断线时保留输入区', () => {
  it('选目录前的草稿跨刷新恢复，选定目录后只在该目录恢复', () => {
    const initial = useChatStore.getState()
    setPromptAccount('', 'local')
    useChatStore.setState({ ...connectedRuntime('codex'), conn: 'ready', sessionId: undefined, emptyCwd: undefined })
    let view = render(<Composer />)
    try {
      const input = () => screen.getByRole('textbox')
      fireEvent.change(input(), { target: { value: '重启前的草稿' } })
      view.unmount()
      view = render(<Composer />)
      expect(input()).toHaveValue('重启前的草稿')
      act(() => useChatStore.getState().setEmptyCwd('/work'))
      expect(input()).toHaveValue('重启前的草稿')
      act(() => useChatStore.setState({ emptyCwd: undefined }))
      expect(input()).toHaveValue('')
      act(() => useChatStore.getState().setEmptyCwd('/work'))
      expect(input()).toHaveValue('重启前的草稿')
    } finally {
      view.unmount()
      setPromptAccount('', null)
      useChatStore.setState(initial, true)
    }
  })

  it.each(['Hub', 'Host'])('%s 断开后保留草稿和控件，重新握手后按新能力恢复', async source => {
    const previous = useThemeStore.getState().preference
    const initial = useChatStore.getState()
    const host = { hostId: 'h', hostName: 'Test', online: true }
    const runtime = connectedRuntime('codex', { modelCatalog: true, sessionModes: true, images: true })
    vi.clearAllMocks()
    useThemeStore.getState().setTheme('codex')
    useChatStore.setState({
      ...runtime, selectedHostId: 'h', hosts: [host], sessionId: 'test', cwd: '/test', conn: 'ready',
      modelName: 'Model A', currentModelId: 'model-a', historyLoading: false, newSessionPending: false,
      refreshGitInfo: vi.fn(), refreshRunningTasks: vi.fn(),
    })
    useChatStore.setState({ runtimeModeSnapshot: { scope: workspaceScope(useChatStore.getState()), permission: 'auto' } })
    const view = render(<Composer />)
    try {
      const input = screen.getByRole('textbox')
      fireEvent.change(input, { target: { value: '断线前的草稿' } })
      const controls = ['选择图片', 'Model A', '帮我审批', '发送消息'].map(name => screen.getByRole('button', { name }))
      for (const control of controls) expect(control).toBeEnabled()
      const { handleEvent, refreshHosts, dismissNotice } = useChatStore.getState()
      await act(async () => {
        if (source === 'Hub') handleEvent({ type: 'hub_conn', online: false })
        else await refreshHosts({ hosts: [{ ...host, online: false }] })
      })
      act(() => dismissNotice())
      for (const control of controls) {
        expect(control).toBeVisible()
        expect(control).toBeDisabled()
      }
      expect(input).toBeVisible()
      expect(input).toBeEnabled()
      fireEvent.change(input, { target: { value: '断线时改的草稿' } })
      expect(input).toHaveValue('断线时改的草稿')
      fireEvent.keyDown(input, { key: 'Enter' })
      fireEvent.click(controls[3])
      await useChatStore.getState().send('禁止发送')
      expect(transport.prompt).not.toHaveBeenCalled()
      expect(input).toHaveValue('断线时改的草稿')
      if (source === 'Hub') act(() => handleEvent({ type: 'hub_conn', online: true }))
      expect(input).toBeEnabled()
      vi.mocked(transport.status).mockResolvedValueOnce({
        hostId: 'h', ready: true, capabilityVersion: CAPABILITY_VERSION,
        runtimes: [runtimeInfo('codex', { modelCatalog: true })],
      })
      await act(async () => refreshHosts({ hosts: [host] }))
      expect(input).toBeEnabled()
      expect(screen.queryByRole('button', { name: '选择图片' })).toBeNull()
      expect(screen.queryByRole('button', { name: '帮我审批' })).toBeNull()
      await act(async () => fireEvent.click(screen.getByRole('button', { name: '发送消息' })))
      expect(transport.prompt).toHaveBeenCalledExactlyOnceWith([{ type: 'text', text: '断线时改的草稿' }], expect.anything())
    } finally {
      view.unmount()
      useThemeStore.getState().setTheme(previous)
      useChatStore.setState(initial, true)
    }
  })
})

describe('会话被其他客户端占用', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useChatStore.setState({
      ...connectedRuntime('codex', { sessionModes: true, modelCatalog: true, deferModelPreview: true, steer: true }),
      sessionId: 'locked', cwd: '/test', conn: 'ready', historyLoading: false, newSessionPending: false,
      sessions: [], entries: [], modelCatalogScope: undefined, sessionInUseScope: undefined, pending: [],
    })
  })

  it.each(['runtimeModels', 'runtimeModes'] as const)('从 %s 获知占用后收起输入栏，切换会话后恢复', async (source) => {
    vi.mocked(transport[source]).mockRejectedValueOnce(Object.assign(new Error('locked'), { code: 'session_in_use' }))
    render(<Composer />)
    expect(transport[source]).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: source === 'runtimeModels' ? '选择模型' : '查看权限' }))
    expect(await screen.findByRole('button', { name: '重试' })).toBeEnabled()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('button', { name: '创建聊天分支' })).toBeNull()
    expect(pushToast).not.toHaveBeenCalled()
    await useChatStore.getState().send('blocked')
    expect(transport.prompt).not.toHaveBeenCalled()
    act(() => useChatStore.setState({ sessionId: 'free' }))
    expect(screen.getByRole('textbox')).toBeEnabled()
    expect(screen.queryByRole('button', { name: '重试' })).toBeNull()
  })

  it('回合中只开放运行时允许的权限，保持 Plan 和沙箱禁用', async () => {
    const modes = { permission: 'workspace-write', plan: false, options: [
      { value: 'workspace-write', name: 'Workspace Write', duringTurn: true },
      { value: 'auto', name: 'Auto', duringTurn: true },
      { value: 'read-only', name: 'Read Only' },
    ] }
    useChatStore.setState({ conn: 'busy' })
    vi.mocked(transport.runtimeModes).mockResolvedValueOnce(modes)
    vi.mocked(transport.setRuntimeMode).mockResolvedValueOnce({ ...modes, permission: 'auto' })
    render(<Composer />)
    fireEvent.click(screen.getByRole('button', { name: '查看权限' }))
    expect((await screen.findByText('Read Only')).closest('button')).toBeDisabled()
    expect(screen.getByText('Plan').closest('button')).toBeDisabled()
    fireEvent.click(screen.getByText('Auto'))
    expect(transport.setRuntimeMode).toHaveBeenCalledWith('codex', 'locked', { permission: 'auto' })
    expect(await screen.findByRole('button', { name: '帮我审批' })).toBeEnabled()
    expect(useChatStore.getState().conn).toBe('busy')
  })

  it('Grok 新对话在选择目录前可以暂存权限，Plan 仍要求会话', async () => {
    const grokModes = {
      permission: 'auto',
      options: [
        { value: 'normal', name: 'Normal', duringTurn: true },
        { value: 'auto', name: '帮我审批', duringTurn: true },
        { value: 'always-approve', name: 'Always-Approve', unrestricted: true, duringTurn: true },
      ],
    }
    vi.mocked(transport.runtimeModes).mockResolvedValueOnce(grokModes)
    useChatStore.setState({ ...connectedRuntime('grok', { permissions: true, sessionModes: true, 'grok.mode': true }),
      sessionId: undefined, emptyCwd: undefined, permissionMode: 'auto', pendingMode: undefined })
    render(<Composer />)
    fireEvent.click(await screen.findByRole('button', { name: '帮我审批' }))
    expect(screen.queryByText('Plan')).toBeNull()
    fireEvent.click(screen.getByText('Normal'))
    await screen.findByRole('button', { name: 'normal' })
    act(() => useChatStore.getState().setEmptyCwd('/project'))
    expect(screen.getByRole('button', { name: 'normal' })).toBeEnabled()
    expect(useChatStore.getState().permissionMode).toBe('auto')
    expect(useChatStore.getState().pendingMode?.patch?.permission).toBe('normal')
    expect(transport.runtimeModes).toHaveBeenCalledWith('grok', undefined)
    expect(transport.setRuntimeMode).not.toHaveBeenCalled()
  })

  it('回放权限直接可见，忙时能打开菜单查看，空闲后才能修改', async () => {
    const scope = workspaceScope(useChatStore.getState())
    const modes = { permission: 'read-only', plan: true, options: [
      { value: 'read-only', name: 'Read Only' }, { value: 'workspace-write', name: 'Workspace Write' },
    ] }
    useChatStore.setState({ runtimeModeSnapshot: { scope, permission: modes.permission, plan: true }, conn: 'busy' })
    vi.mocked(transport.runtimeModes).mockResolvedValueOnce(modes).mockResolvedValueOnce(modes)
    render(<Composer />)
    expect(transport.runtimeModes).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'plan·read-only' }))
    expect(await screen.findByText('当前回合结束后可切换权限')).toBeVisible()
    expect((await screen.findByText('Read Only')).closest('button')).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('Workspace Write').closest('button')).toBeDisabled()
    act(() => useChatStore.setState({ conn: 'ready' }))
    await waitFor(() => expect(screen.getByText('Workspace Write').closest('button')).toBeEnabled())
    act(() => useChatStore.setState({ sessionId: 'other' }))
    expect(screen.queryByRole('dialog', { name: '会话权限' })).toBeNull()
    expect(screen.getByRole('button', { name: '查看权限' })).toBeEnabled()
  })

  it('普通权限错误仍可重试，之前会话的迟到冲突不会锁住当前会话', async () => {
    let reject!: (error: Error) => void
    vi.mocked(transport.runtimeModels).mockImplementationOnce(() => new Promise((_, fail) => { reject = fail }))
    render(<Composer />)
    fireEvent.click(screen.getByRole('button', { name: '选择模型' }))
    vi.mocked(transport.runtimeModes).mockRejectedValueOnce(Object.assign(new Error('conflict'), { httpStatus: 409 }))
    act(() => useChatStore.setState({ sessionId: 'free' }))
    fireEvent.click(screen.getByRole('button', { name: '查看权限' }))
    await act(async () => reject(Object.assign(new Error('locked'), { code: 'session_in_use' })))
    expect(await screen.findByRole('button', { name: '权限 · 重试' })).toBeEnabled()
    expect(screen.getByRole('textbox')).toBeEnabled()
    expect(sessionInUse(useChatStore.getState())).toBe(false)
  })
})

describe('Composer 插话会话隔离', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useChatStore.setState({
      sessionId: 'session-A', cwd: '/test/cwd', conn: 'busy',
      ...connectedRuntime('grok', { interject: true, followUp: true }),
      historyLoading: false, newSessionPending: false, entries: [], pending: [],
    })
    usePromptQueue.setState({ queue: [], sending: false })
  })

  it('Ctrl+L 使用当前标签页会话，切换后使用新会话', () => {
    render(<Composer />)
    const input = screen.getByRole('textbox')
    for (const sessionId of ['session-A', 'session-B']) {
      act(() => useChatStore.setState({ sessionId }))
      fireEvent.change(input, { target: { value: `only ${sessionId}` } })
      fireEvent.keyDown(input, { key: 'l', ctrlKey: true })
      expect(transport.interject).toHaveBeenLastCalledWith({ text: `only ${sessionId}`, sessionId })
      expect(input).toHaveValue('')
    }
  })

  it('Pi 的 Ctrl+L 只引导本条，下一次 Enter 仍按队列设置发送', () => {
    const sessionId = `pi_${'a'.repeat(32)}`
    useChatStore.setState({ ...connectedRuntime('pi', { steer: true, followUp: true, hostQueue: true }), sessionId, currentPromptId: 'running' })
    usePins.getState().setFePrefs({ steerFollowUps: false })
    render(<Composer />)
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '先看这里' } })
    fireEvent.keyDown(input, { key: 'l', ctrlKey: true })
    expect(input).toHaveValue('')
    fireEvent.change(input, { target: { value: '稍后处理' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    const [first, second] = usePromptQueue.getState().queue
    expect(transport.prompt).toHaveBeenNthCalledWith(1, [{ type: 'text', text: '先看这里' }], {
      sessionId, questionTimeoutSecs: 1800, promptId: first.id, steer: true,
    })
    expect(transport.prompt).toHaveBeenNthCalledWith(2, [{ type: 'text', text: '稍后处理' }], {
      sessionId, questionTimeoutSecs: 1800, promptId: second.id,
    })
    expect(transport.interject).not.toHaveBeenCalled()
    expect(useChatStore.getState().currentPromptId).toBe('running')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(transport.queueInterject).not.toHaveBeenCalled()
  })

  it('按新运行时声明的能力复用引导设置，不支持插话时保留草稿', () => {
    const sessionId = `example_${'b'.repeat(32)}`
    const runtime = { id: 'example', name: 'Example', available: true, capabilities: { followUp: true, steer: true } }
    useChatStore.setState({ sessionId, runtimes: [runtime] })
    usePins.getState().setFePrefs({ steerFollowUps: true })
    render(<Composer />)
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '引导' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(transport.prompt).toHaveBeenCalledWith([{ type: 'text', text: '引导' }],
      expect.objectContaining({ sessionId, steer: true }))
    act(() => useChatStore.setState({ runtimes: [{ ...runtime, capabilities: { followUp: true, steer: false } }] }))
    fireEvent.change(input, { target: { value: '保留' } })
    fireEvent.keyDown(input, { key: 'l', ctrlKey: true })
    expect(input).toHaveValue('保留')
    expect(transport.prompt).toHaveBeenCalledTimes(1)
    expect(transport.interject).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(transport.prompt).toHaveBeenLastCalledWith([{ type: 'text', text: '保留' }],
      { sessionId, questionTimeoutSecs: 1800, promptId: expect.any(String) })
  })

  it('仅支持引导时 Enter 使用实际能力，未握手时保留草稿', () => {
    const sessionId = 'opaque'
    useChatStore.setState({ sessionId, sessions: [{ sessionId, runtimeId: 'custom' }],
      runtimes: [{ id: 'custom', name: 'custom', available: true,
        capabilities: { hostQueue: true, steer: true, followUp: false } }] })
    render(<Composer />)
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '单次引导' } })
    act(() => useChatStore.setState({ runtimeHost: undefined }))
    expect(input).toBeEnabled()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input).toHaveValue('单次引导')
    expect(transport.prompt).not.toHaveBeenCalled()
    act(() => useChatStore.setState({ runtimeHost: 'h' }))
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(transport.prompt).toHaveBeenCalledWith([{ type: 'text', text: '单次引导' }],
      expect.objectContaining({ sessionId, steer: true }))
    expect(usePromptQueue.getState().queue[0].behavior).toBe('steer')
  })

  it('Pi 显式关闭忙时追加能力时 Enter 不清空草稿', () => {
    useChatStore.setState({
      sessionId: `pi_${'c'.repeat(32)}`,
      runtimes: [{ id: 'pi', name: 'Pi', available: true, capabilities: { followUp: false } }],
    })
    render(<Composer />)
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '继续' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input).toHaveValue('继续')
    expect(transport.prompt).not.toHaveBeenCalled()
    expect(usePromptQueue.getState().queue).toHaveLength(0)
  })

  afterEach(() => {
    applyUiSettings({})
    useChatStore.setState({ runtimes: undefined, currentPromptId: undefined })
  })

  it.each(['missing', 'loading'])('%s 时不发送也不清空草稿', (state) => {
    useChatStore.setState(state === 'missing' ? { sessionId: '' } : { historyLoading: true })
    render(<Composer />)
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '保留草稿' } })
    fireEvent.keyDown(input, { key: 'l', ctrlKey: true })
    expect(transport.interject).not.toHaveBeenCalled()
    expect(input).toHaveValue('保留草稿')
    expect(pushToast).toHaveBeenCalled()
  })
})

describe('Composer 切换会话中发送不吞内容', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useChatStore.setState({
      ...connectedRuntime('grok', { shell: true, images: true }),
      turnStartedAt: undefined, currentPromptId: undefined,
      sessionId: 'test-sess-1',
      cwd: '/test/cwd',
      conn: 'ready',
      historyLoading: false,
      newSessionPending: false,
      emptyWorktreeBusy: false,
      entries: [],
      pending: [],
    })
    usePromptQueue.setState({
      queue: [],
      sending: false,
    })
  })

  it('新对话必须选择工作目录，Enter 和 Ctrl+Enter 都保留草稿', () => {
    useChatStore.getState().resetToEmpty()
    render(<Composer />)
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '保留这条消息' } })
    for (const ctrlKey of [false, true]) {
      fireEvent.keyDown(input, { key: 'Enter', code: 'Enter', ctrlKey })
      expect(input).toHaveValue('保留这条消息')
    }
    const submit = screen.getByRole('button', { name: '发送消息' })
    expect(submit).toBeDisabled()
    act(() => useChatStore.getState().setEmptyCwd('/project'))
    expect(submit).toBeEnabled()
    expect(input).toHaveValue('保留这条消息')
    expect(transport.newSession).not.toHaveBeenCalled()
    expect(transport.prompt).not.toHaveBeenCalled()
  })

  it('首条消息显示时就清空输入框，迟到的回执不打断下一条草稿', async () => {
    useChatStore.getState().resetToEmpty('/project')
    vi.mocked(transport.newSession).mockResolvedValueOnce({ sessionId: 'new' })
    let acknowledge!: () => void
    vi.mocked(transport.prompt).mockImplementationOnce(() => new Promise<void>(resolve => { acknowledge = resolve }))
    render(<Composer />)
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '首条消息' } })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '发送消息' })) })
    expect(useChatStore.getState().entries).toContainEqual(expect.objectContaining({
      kind: 'user', text: '首条消息', delivery: 'sending',
    }))
    expect(input).toHaveValue('')
    fireEvent.change(input, { target: { value: '下一条草稿' } })
    act(() => input.blur())
    await act(async () => acknowledge())
    expect(input).toHaveValue('下一条草稿')
    expect(input).not.toHaveFocus()
    expect(transport.prompt).toHaveBeenCalledTimes(1)
  })

  it('建会话期间重复提交只发送一次，并保留用户更新的草稿', async () => {
    useChatStore.getState().resetToEmpty('/project')
    let create!: () => void
    vi.mocked(transport.newSession).mockImplementationOnce(() => new Promise(resolve => {
      create = () => resolve({ sessionId: 'new' })
    }))
    render(<Composer />)
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '原稿' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input).toHaveValue('原稿')
    fireEvent.change(input, { target: { value: '改过的草稿' } })
    await act(async () => create())
    expect(transport.newSession).toHaveBeenCalledTimes(1)
    expect(transport.prompt).toHaveBeenCalledExactlyOnceWith([{ type: 'text', text: '原稿' }], expect.anything())
    expect(input).toHaveValue('改过的草稿')
  })

  it('建会话失败时保留原稿，重试成功后清空', async () => {
    useChatStore.getState().resetToEmpty('/project')
    vi.mocked(transport.newSession).mockRejectedValueOnce(new Error('创建失败')).mockResolvedValueOnce({ sessionId: 'retry' })
    render(<Composer />)
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '请保留' } })
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })
    expect(input).toHaveValue('请保留')
    expect(transport.prompt).not.toHaveBeenCalled()
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })
    expect(input).toHaveValue('')
    expect(transport.prompt).toHaveBeenCalledExactlyOnceWith([{ type: 'text', text: '请保留' }], expect.anything())
  })

  it('首条消息还在等待回执时，下一条消息可正常入队并清空', async () => {
    useChatStore.setState(connectedRuntime('grok', { followUp: true }))
    useChatStore.getState().resetToEmpty('/project')
    vi.mocked(transport.newSession).mockResolvedValueOnce({ sessionId: 'new-queue' })
    let acknowledge!: () => void
    vi.mocked(transport.prompt).mockImplementationOnce(() => new Promise<void>(resolve => { acknowledge = resolve }))
    render(<Composer />)
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '第一条' } })
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })
    fireEvent.change(input, { target: { value: '排队消息' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(input).toHaveValue('')
    expect(usePromptQueue.getState().queue.map(item => item.text)).toEqual(['排队消息'])
    await act(async () => acknowledge())
    expect(transport.prompt).toHaveBeenCalledTimes(2)
  })

  it('已有会话的图片校验失败后，重试能发出原文和附件', async () => {
    useChatStore.setState({
      ...connectedRuntime('grok', { images: true, modelCatalog: true }),
      modelCatalogScope: undefined,
      branchDraft: {
        scope: workspaceScope(useChatStore.getState()), text: '看图',
        images: [{ data: 'data:image/png;base64,AA==', name: 'demo.png' }],
      },
    })
    vi.mocked(transport.runtimeModels).mockRejectedValueOnce(new Error('校验失败'))
    render(<Composer />)
    const input = screen.getByRole('textbox')
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })
    expect(input).toHaveValue('看图')
    expect(transport.prompt).not.toHaveBeenCalled()
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter' }) })
    expect(transport.prompt).toHaveBeenCalledExactlyOnceWith([
      { type: 'text', text: '看图' }, expect.objectContaining({ type: 'image', data: 'AA==' }),
    ], expect.anything())
    expect(input).toHaveValue('')
  })

  it('建 worktree 在飞时按 Enter：提示并保留草稿，不挂起也不发送', () => {
    useChatStore.setState({ emptyWorktreeBusy: true })

    render(<Composer />)
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    fireEvent.change(textarea, { target: { value: '首条消息' } })
    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter' })

    expect(pushToast).toHaveBeenCalledWith('正在创建 worktree，请稍候')
    expect(textarea.value).toBe('首条消息')
    expect(transport.newSession).not.toHaveBeenCalled()
    expect(transport.prompt).not.toHaveBeenCalled()
  })

  it('正在切换会话（historyLoading 为 true）时按 Enter：弹出提示且保留输入框内容', () => {
    useChatStore.setState({ historyLoading: true })

    render(<Composer />)
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement

    fireEvent.change(textarea, { target: { value: '我的重要提问内容' } })
    expect(textarea.value).toBe('我的重要提问内容')

    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter' })

    // 弹出切换提示，输入框内容不被清空吞掉
    expect(pushToast).toHaveBeenCalledWith('正在切换会话，请稍候再发送')
    expect(textarea.value).toBe('我的重要提问内容')
    expect(transport.prompt).not.toHaveBeenCalled()
  })

  it('正在切换会话且当前为 busy 时按 Enter：弹出提示且保留输入框内容，不入队', () => {
    useChatStore.setState({ historyLoading: true, conn: 'busy' })

    render(<Composer />)
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement

    fireEvent.change(textarea, { target: { value: 'busy 时的排队内容' } })
    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter' })

    expect(pushToast).toHaveBeenCalledWith('正在切换会话，请稍候再发送')
    expect(textarea.value).toBe('busy 时的排队内容')
    expect(usePromptQueue.getState().queue).toHaveLength(0)
  })

  it('正在切换会话时按 Ctrl+Enter：弹出提示且保留输入框内容', () => {
    useChatStore.setState({ historyLoading: true })

    render(<Composer />)
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement

    fireEvent.change(textarea, { target: { value: '急迫内容' } })
    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter', ctrlKey: true })

    expect(pushToast).toHaveBeenCalledWith('正在切换会话，请稍候再发送')
    expect(textarea.value).toBe('急迫内容')
    expect(transport.prompt).not.toHaveBeenCalled()
  })

  it('切换会话结束（historyLoading 为 false）后按 Enter：正常发送并清空输入框', async () => {
    useChatStore.setState({ historyLoading: false })

    render(<Composer />)
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement

    fireEvent.change(textarea, { target: { value: '可以正常发送的消息' } })
    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter' })

    expect(pushToast).not.toHaveBeenCalled()
    expect(textarea.value).toBe('')
    expect(transport.prompt).toHaveBeenCalled()
  })

  it('切换到 Codex 主题后，发送按钮保留切换中的草稿并在会话就绪后只发送一次', async () => {
    const previous = useThemeStore.getState().preference
    const { unmount } = render(<Composer />)
    try {
      fireEvent.change(screen.getByRole('textbox'), { target: { value: '保留这条草稿' } })
      act(() => {
        useChatStore.setState({ historyLoading: true })
        useThemeStore.getState().setTheme('codex')
      })
      const send = screen.getByRole('button', { name: '发送消息' })
      fireEvent.click(send)
      expect(transport.prompt).not.toHaveBeenCalled()
      expect(screen.getByRole('textbox')).toHaveValue('保留这条草稿')

      act(() => useChatStore.setState({ historyLoading: false }))
      await act(async () => { fireEvent.click(send) })
      expect(transport.prompt).toHaveBeenCalledTimes(1)
      expect(vi.mocked(transport.prompt).mock.calls[0][0]).toEqual([{ type: 'text', text: '保留这条草稿' }])
      expect(screen.getByRole('textbox')).toHaveValue('')
    } finally {
      unmount()
      useThemeStore.getState().setTheme(previous)
    }
  })

  describe('触控/移动端焦点守卫与视觉状态', () => {
    const originalMatchMedia = window.matchMedia

    afterEach(() => {
      window.matchMedia = originalMatchMedia
    })

    it('触控设备下：未获真实焦点时 promptFocused 为 0，不虚假显示激活边框', () => {
      window.matchMedia = vi.fn().mockImplementation((query: string) => ({
        matches: query.includes('coarse'),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }))
      useChatStore.setState({ focusMode: 'prompt' })

      const { container } = render(<Composer />)
      const chrome = container.querySelector('[data-prompt-focused]')
      expect(chrome?.getAttribute('data-prompt-focused')).toBe('0')

      const textarea = screen.getByRole('textbox')
      fireEvent.focus(textarea)
      expect(chrome?.getAttribute('data-prompt-focused')).toBe('1')

      fireEvent.blur(textarea)
      expect(chrome?.getAttribute('data-prompt-focused')).toBe('0')
    })

    it('触控设备下：focusMode 从 scrollback 切回 prompt 时，不自动弹起软键盘（不调用 focus）', () => {
      window.matchMedia = vi.fn().mockImplementation((query: string) => ({
        matches: query.includes('coarse'),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }))
      useChatStore.setState({ focusMode: 'scrollback' })

      render(<Composer />)
      const textarea = screen.getByRole('textbox')
      const focusSpy = vi.spyOn(textarea, 'focus')

      useChatStore.setState({ focusMode: 'prompt' })
      expect(focusSpy).not.toHaveBeenCalled()
    })

    it('触控设备下：发送消息后自动调用 blur 收起输入法，不强占焦点', async () => {
      window.matchMedia = vi.fn().mockImplementation((query: string) => ({
        matches: query.includes('coarse'),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }))
      useChatStore.setState({ historyLoading: false, conn: 'ready' })

      render(<Composer />)
      const textarea = screen.getByRole('textbox')
      const blurSpy = vi.spyOn(textarea, 'blur')

      fireEvent.change(textarea, { target: { value: '触控端发送' } })
      fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter' })

      await waitFor(() => {
        expect(blurSpy).toHaveBeenCalled()
      })
    })

    it('触控设备下：渲染选图入口，选中的图片成为缩略图', async () => {
      window.matchMedia = vi.fn().mockImplementation((query: string) => ({
        matches: query.includes('coarse'),
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }))

      const { container } = render(<Composer />)
      const picker = container.querySelector(
        'input[type=file]',
      ) as HTMLInputElement
      expect(picker).not.toBeNull()
      expect(picker.accept).toBe('image/*')

      const file = new File([new Uint8Array([1, 2, 3])], 'album.png', {
        type: 'image/png',
      })
      fireEvent.change(picker, { target: { files: [file] } })

      await waitFor(() =>
        expect(container.querySelector('img')?.getAttribute('alt')).toBe(
          'album.png',
        ),
      )
    })

    it.each([true, false])('桌面 DSH 选图时按需确认当前模型图片能力 (%s)', async supportsImages => {
      window.matchMedia = vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }))

      useChatStore.setState({
        ...connectedRuntime('dsh', { images: true, imageHandshake: true, modelCatalog: true }),
        modelCatalogScope: undefined, modelImages: undefined, currentModelId: 'selected', modelName: 'Selected',
      })
      vi.mocked(transport.runtimeModels).mockResolvedValueOnce({
        currentModelId: 'selected', supportsImages: true,
        availableModels: [{ modelId: 'selected', name: 'Selected', supportsImages }],
      })
      const { container } = render(<Composer />)
      const picker = container.querySelector<HTMLInputElement>('input[type=file]')!
      const click = vi.spyOn(picker, 'click')
      fireEvent.click(screen.getByRole('button', { name: '选择图片' }))
      expect(click).toHaveBeenCalledOnce()
      const image = new File(['png'], 'desktop.png', { type: 'image/png' })
      const other = new File(['text'], 'notes.txt', { type: 'text/plain' })
      fireEvent.change(picker, { target: { files: [image, other] } })
      if (supportsImages) {
        expect(await screen.findByAltText('desktop.png')).toBeVisible()
        expect(screen.queryByAltText('notes.txt')).toBeNull()
      } else {
        await waitFor(() => expect(pushToast).toHaveBeenCalledWith('当前模型不支持图片输入'))
        expect(screen.queryByAltText('desktop.png')).toBeNull()
        expect(screen.queryByLabelText('选择图片')).toBeNull()
      }
    })

    it('桌面设备下：初次挂载不偷抢焦点，focusMode 切回 prompt 时响应聚焦', async () => {
      window.matchMedia = vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      }))
      useChatStore.setState({ focusMode: 'scrollback' })

      render(<Composer />)
      const textarea = screen.getByRole('textbox')
      const focusSpy = vi.spyOn(textarea, 'focus')

      // 桌面端状态实际切回 prompt 时聚焦
      act(() => {
        useChatStore.setState({ focusMode: 'prompt' })
      })
      await waitFor(() => {
        expect(focusSpy).toHaveBeenCalled()
      })
    })
  })
})

describe('Composer shell 模式（`!`）走 host 直连 bash 回合', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useChatStore.setState({
      ...connectedRuntime('grok', { shell: true, images: true }),
      sessionId: 'test-sess-1',
      cwd: '/test/cwd',
      conn: 'ready',
      historyLoading: false,
      newSessionPending: false,
      entries: [],
      pending: [],
      turnStartedAt: undefined,
      currentPromptId: undefined,
    })
    usePromptQueue.setState({ queue: [], sending: false })
  })

  it('Enter 提交命令：prompt 带块 _meta.bash_command，用户行标 isShell', async () => {
    render(<Composer />)
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement

    // `!` 进 shell 模式（前缀不进缓冲），再输入命令本体
    fireEvent.change(textarea, { target: { value: '!' } })
    expect(textarea.value).toBe('')
    fireEvent.change(textarea, { target: { value: 'git status' } })
    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter' })

    await waitFor(() => expect(transport.prompt).toHaveBeenCalled())
    const [blocks] = vi.mocked(transport.prompt).mock.calls[0]
    expect(blocks).toEqual([
      { type: 'text', text: 'git status', _meta: { bash_command: 'git status' } },
    ])
    const userRow = useChatStore
      .getState()
      .entries.find((e) => e.kind === 'user')
    expect(userRow).toMatchObject({ kind: 'user', text: 'git status', isShell: true })
    // 命令输出由 host 的 Execute 工具行承载，本地不再塞临时行
    expect(useChatStore.getState().entries.filter((e) => e.kind === 'session_event')).toHaveLength(0)
    expect(textarea.value).toBe('')
  })

  it('空输入框一次性输入/粘贴 `!echo hi` 直接进入 shell 模式并带 bash_command 提交', async () => {
    useChatStore.setState({
      ...connectedRuntime('codex', { shell: true }),
      sessionId: 's-shell',
      cwd: '/test/cwd',
      sessions: [{ sessionId: 's-shell', runtimeId: 'codex', cwd: '/test/cwd' }],
    })
    render(<Composer />)
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '!echo hi' } })
    expect(input).toHaveValue('echo hi')
    await act(async () => { fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' }) })
    await waitFor(() => expect(transport.prompt).toHaveBeenCalled())
    const [blocks] = vi.mocked(transport.prompt).mock.calls[0]
    expect(blocks).toEqual([{ type: 'text', text: 'echo hi', _meta: { bash_command: 'echo hi' } }])
  })

  it('Pi 忙时（queueShell: false）拦截 ! 进入 shell 模式，且空 shell 模式在变忙时自动退出', () => {
    useChatStore.setState({
      ...connectedRuntime('pi', { shell: true, followUp: true, hostQueue: true }),
      sessionId: 'pi_busy_1',
      cwd: '/test/cwd',
      conn: 'busy',
    })
    render(<Composer />)
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement

    // 忙时输入 ! 保持普通文本，不进入 shell 模式
    fireEvent.change(textarea, { target: { value: '!' } })
    expect(textarea.value).toBe('!')
    expect(textarea.placeholder).not.toContain('! 前缀')

    // 空闲时可进入 shell 模式；随后会话变忙且输入为空时自动退出 shell 模式
    fireEvent.change(textarea, { target: { value: '' } })
    act(() => useChatStore.setState({ conn: 'ready' }))
    fireEvent.change(textarea, { target: { value: '!' } })
    expect(textarea.value).toBe('')
    expect(textarea.placeholder).toContain('! 前缀')
    act(() => useChatStore.setState({ conn: 'busy' }))
    expect(textarea.placeholder).not.toContain('! 前缀')
  })

  it('Grok（shell + queueShell）空闲与忙时都能进入 ! shell 模式，且吞掉 Enter 后残余换行', async () => {
    useChatStore.setState({
      ...connectedRuntime('grok', { shell: true, queueShell: true, followUp: true }),
      sessionId: 'grok_shell_1',
      cwd: '/test/cwd',
      conn: 'ready',
    })
    usePromptQueue.setState({ queue: [], sending: false, snapshotReady: true, sessionId: 'grok_shell_1' })
    render(<Composer />)
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement

    // 模拟上次 Enter 提交后残留的 \n，输入 ! 仍能切入直接 shell 模式而不是发成 LLM 文本
    fireEvent.change(textarea, { target: { value: '\n' } })
    fireEvent.change(textarea, { target: { value: '\n!' } })
    expect(textarea.value).toBe('')
    expect(textarea.placeholder).toContain('! 前缀')
    fireEvent.change(textarea, { target: { value: 'echo ok' } })
    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter' })
    // 提交后紧跟的残余换行事件被吞掉
    fireEvent.change(textarea, { target: { value: '\n' } })
    fireEvent.keyUp(window, { key: 'Enter' })
    await waitFor(() => expect(transport.prompt).toHaveBeenCalled())
    expect(textarea.value).toBe('')

    // 忙时（queueShell: true）同样可进入 shell 模式并把 bash_command 入队
    act(() => useChatStore.setState({ conn: 'busy' }))
    fireEvent.change(textarea, { target: { value: '!' } })
    expect(textarea.value).toBe('')
    expect(textarea.placeholder).toContain('! 前缀')
    fireEvent.change(textarea, { target: { value: 'echo queued' } })
    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter' })
    fireEvent.keyUp(window, { key: 'Enter' })
    await waitFor(() => expect(usePromptQueue.getState().queue.length).toBeGreaterThan(0))
    expect(usePromptQueue.getState().queue[0]?.blocks).toEqual([
      { type: 'text', text: 'echo queued', _meta: { bash_command: 'echo queued' } },
    ])
  })

  it('OpenCode / Pi 输入 /delete 直接按 Enter：清空输入并在 keyup 后打开删除确认弹窗', async () => {
    const prevShowModal = HTMLDialogElement.prototype.showModal
    HTMLDialogElement.prototype.showModal = vi.fn()
    useThemeStore.getState().setTheme('codex')
    useUiStore.setState({ overlay: null })
    useChatStore.setState({
      ...connectedRuntime('opencode', { nativeDirectDelete: true }),
      sessionId: 'opencode_del_1',
      cwd: '/test/cwd',
      sessionTitle: 'QA-OpenCode',
      conn: 'ready',
    })
    try {
      render(<Composer />)
      const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
      fireEvent.change(textarea, { target: { value: '/delete' } })
      fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter' })
      expect(textarea.value).toBe('')
      // keydown 尚未释放，避免与原生 dialog showModal 争抢按键
      expect(useUiStore.getState().overlay).toBeNull()
      fireEvent.keyUp(window, { key: 'Enter' })
      await waitFor(() =>
        expect(useUiStore.getState().overlay).toMatchObject({
          kind: 'session-action',
          action: 'delete',
          title: 'QA-OpenCode',
        }),
      )
    } finally {
      HTMLDialogElement.prototype.showModal = prevShowModal
      useUiStore.setState({ overlay: null })
    }
  })
})

describe('Composer 立即发送拦截确认', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useChatStore.setState({
      sessionId: 'test-sess-1',
      ...connectedRuntime('grok', { followUp: true, interject: true, queueInterject: true, nativeFollowUpPreference: true,
        'grok.settings': true, 'grok.settings.manage': true }),
      cwd: '/test/cwd',
      conn: 'ready',
      historyLoading: false,
      newSessionPending: false,
      entries: [],
      pending: [],
      xaiRequests: [],
    })
    usePromptQueue.setState({
      queue: [],
      sending: false, snapshotReady: true, sessionId: 'test-sess-1',
    })
  })

  it('存在 xaiRequests 时立即发送先弹窗拦截，确认后才真正调 queueInterject', async () => {
    useChatStore.setState({
      xaiRequests: [
        {
          requestId: 'r-ask', sessionId: 'test-sess-1', receivedAt: 100, interactionKind: 'question',
          method: 'x.ai/ask_user_question',
          params: {},
        },
      ],
    })
    usePromptQueue.setState({
      queue: [
        {
          id: 'q1',
          text: '插队消息',
          blocks: [],
          version: 1,
          ts: Date.now(),
        },
      ],
    })

    render(<Composer />)
    const sendNowBtn = screen.getByTitle('立即发送这条')
    fireEvent.click(sendNowBtn)

    // 弹出确认弹窗，transport.queueInterject 尚未被调用
    expect(screen.getByRole('dialog', { name: '立即发送确认' })).not.toBeNull()
    expect(transport.queueInterject).not.toHaveBeenCalled()

    // 点击仍要立即发送
    fireEvent.click(screen.getByRole('button', { name: '仍要立即发送' }))
    expect(transport.queueInterject).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'q1' }),
      'test-sess-1',
    )
  })

  it('立即发送链路断开后保留所有权，等待权威快照', async () => {
    ;(transport.queueInterject as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('host mba 已断开'),
    )
    usePromptQueue.setState({
      queue: [{ id: 'q1', text: '插队消息', blocks: [], version: 1, ts: Date.now() }],
    })

    render(<Composer />)
    fireEvent.click(screen.getByTitle('立即发送这条'))


    await waitFor(() => {
      const row = usePromptQueue.getState().queue.find((q) => q.id === 'q1')
      expect(row?.degraded).toBeFalsy()
      expect(row?.pending).toBe('立即发送')
    })
    expect(pushToast).toHaveBeenCalledWith(expect.stringContaining('立即发送失败'))
  })

  it('队列属于别的会话（stale）→ 点击不发送，也不留下转圈', () => {
    usePromptQueue.setState({
      queue: [{ id: 'q1', text: '旧会话的排队', blocks: [], version: 1, ts: Date.now() }],
      sessionId: 'gone-sess',
    })

    render(<Composer />)
    fireEvent.click(screen.getByTitle('立即发送这条'))

    expect(transport.queueInterject).not.toHaveBeenCalled()
    expect(document.querySelector('svg.animate-spin')).toBeNull()
  })
})

describe('Composer 队首模式切换（follow_up_behavior）', () => {
  let stopSync: () => void
  afterEach(() => stopSync())
  const promptRow = {
    id: 'q1',
    text: 'queued one',
    blocks: [{ type: 'text', text: 'queued one' }],
    ts: 1,
    version: 1,
  }

  beforeEach(() => {
    vi.clearAllMocks()
    useChatStore.setState({
      sessionId: 'test-sess-1',
      ...connectedRuntime('grok', { followUp: true, interject: true, queueInterject: true, nativeFollowUpPreference: true,
        'grok.settings': true, 'grok.settings.manage': true }),
      cwd: '/test/cwd',
      conn: 'busy',
      historyLoading: false,
      newSessionPending: false,
      entries: [],
      pending: [],
      xaiRequests: [],
    })
    useUiStore.setState({ overlay: null, queuePanelOpen: true })
    usePins.getState().setFePrefs({ steerFollowUps: false })
    Object.assign(transport.providers.grok, { settings: async () => ({ ui: {} }) })
    stopSync = watchNativePreferences(useChatStore)
    usePromptQueue.setState({
      queue: [promptRow],
      sending: false, snapshotReady: true, sessionId: 'test-sess-1',
    } as never)
  })

  it('断线期间队列操作留在原位，不能切换队首模式或立即发送', () => {
    render(<Composer />)
    const toggle = screen.getByRole('button', { name: '队列' })
    const promote = screen.getByTitle('立即发送这条')
    act(() => useChatStore.getState().handleEvent({ type: 'hub_conn', online: false }))
    for (const control of [toggle, promote]) {
      expect(control).toBeVisible()
      expect(control).toBeDisabled()
      fireEvent.click(control)
    }
    expect(usePins.getState().fePrefs.steerFollowUps).toBe(false)
    expect(transport.queueInterject).not.toHaveBeenCalled()
    expect(usePromptQueue.getState().queue).toHaveLength(1)
    act(() => useChatStore.getState().dismissNotice())
  })

  it('忙时处理切到引导后，只有新消息使用引导，已排队消息继续排队', () => {
    useChatStore.setState(connectedRuntime('pi', { followUp: true, steer: true, hostQueue: true }))
    usePromptQueue.setState({ queue: [{ ...promptRow, behavior: 'followUp' as const }], steerAvailable: true })
    render(<Composer />)
    act(() => usePins.getState().setFePrefs({ steerFollowUps: true }))
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: '补充指令' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(usePromptQueue.getState().queue).toMatchObject([
      { id: 'q1', behavior: 'followUp' },
      { text: '补充指令', behavior: 'steer' },
    ])
  })

  it('切到引导后仅同步原生队列行为', async () => {
    const updateSettings = vi.fn(async () => ({ ui: { follow_up_behavior: 'steer' } }))
    Object.assign(transport.providers.grok, { updateSettings })

    render(<Composer />)
    fireEvent.click(screen.getByRole('button', { name: '队列' }))

    await waitFor(() => expect(updateSettings).toHaveBeenCalledWith({
      follow_up_behavior: 'steer',
    }))
  })

  it('当前是 steer → 点击切回 queue', async () => {
    const updateSettings = vi.fn(async (ui: Record<string, unknown>) => ({ ui }))
    Object.assign(transport.providers.grok, { updateSettings })
    usePins.getState().setFePrefs({ steerFollowUps: true })
    await waitFor(() => expect(updateSettings).toHaveBeenCalledWith({ follow_up_behavior: 'steer' }))

    render(<Composer />)
    fireEvent.click(screen.getByRole('button', { name: '引导' }))

    await waitFor(() => expect(updateSettings).toHaveBeenCalledWith({
      follow_up_behavior: 'queue',
    }))
  })

  it('快速切换时按顺序写入 Grok，显示偏好只在前端生效', async () => {
    const writes: unknown[] = []
    let release!: () => void
    const pending = new Promise<void>(resolve => { release = resolve })
    Object.assign(transport.providers.grok, {
      updateSettings: async (ui: Record<string, unknown>) => {
        writes.push(ui)
        await pending
        return { ui }
      },
    })
    const { setFePrefs } = usePins.getState()
    setFePrefs({ toolDensityRank: 0, pageFlipOnSend: false, steerFollowUps: true })
    await waitFor(() => expect(writes).toEqual([{ follow_up_behavior: 'steer' }]))
    setFePrefs({ steerFollowUps: false })
    expect(writes).toHaveLength(1)
    release()
    await waitFor(() => expect(writes).toEqual([{ follow_up_behavior: 'steer' }, { follow_up_behavior: 'queue' }]))
  })

  it('updateSettings 失败 → 弹 toast 且不抛错', async () => {
    const updateSettings = vi.fn(async () => {
      throw new Error('settings rpc failed')
    })
    Object.assign(transport.providers.grok, { updateSettings })

    render(<Composer />)
    fireEvent.click(screen.getByRole('button', { name: '队列' }))

    await waitFor(() => expect(pushToast).toHaveBeenCalledWith(expect.stringContaining('settings rpc failed')))
  })
})

describe('Composer prompt stash caption', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useChatStore.setState({
      sessionId: 'session-A',
      cwd: '/test/cwd',
      conn: 'ready',
      historyLoading: false,
      newSessionPending: false,
      entries: [],
      pending: [],
    })
    usePromptQueue.setState({ queue: [], sending: false })
  })

  it('分叉回填只消费当前会话的提问，已有草稿可在空输入框取回', () => {
    render(<Composer />)
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'existing draft' } })
    act(() => useChatStore.setState({ branchDraft: { scope: 'stale', text: 'stale prompt' } }))
    expect(input).toHaveValue('existing draft')
    const scope = workspaceScope(useChatStore.getState())
    act(() => useChatStore.setState({ branchDraft: { scope, text: 'selected prompt' } }))
    expect(input).toHaveValue('selected prompt')
    expect(useChatStore.getState().branchDraft).toBeUndefined()
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.keyDown(input, { key: 's', ctrlKey: true })
    expect(input).toHaveValue('existing draft')
  })

  it('已有暂存和草稿时延迟取回提问，两份内容都能恢复', () => {
    render(<Composer />)
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'previous stash' } })
    fireEvent.keyDown(input, { key: 's', ctrlKey: true })
    fireEvent.change(input, { target: { value: 'existing draft' } })
    const scope = workspaceScope(useChatStore.getState())
    act(() => useChatStore.setState({ branchDraft: { scope, text: 'selected prompt' } }))
    expect(input).toHaveValue('existing draft')
    const take = screen.getByRole('button', { name: '在空输入框取回提问' })
    expect(take).toBeDisabled()
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.click(take)
    expect(input).toHaveValue('selected prompt')
    fireEvent.change(input, { target: { value: '' } })
    fireEvent.keyDown(input, { key: 's', ctrlKey: true })
    expect(input).toHaveValue('previous stash')
  })

  it('Ctrl+S 把 Stashed 断在 composer 右上角边框上', () => {
    render(<Composer />)
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'draft to park' } })
    fireEvent.keyDown(input, { key: 's', ctrlKey: true })
    const caption = screen.getByTestId('prompt-stash')
    expect(caption.textContent).toBe('Stashed')
    expect(caption.className).toContain('absolute')
    expect(caption.className).toContain('right-2')
    expect(caption.className).toContain('-top-[6px]')
    expect(input).toHaveValue('')
  })
})

describe('Composer 状态行分层（操作回执 vs 连接/回合阶段）', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useChatStore.setState({
      sessionId: 's1',
      cwd: '/test/cwd',
      conn: 'ready',
      phaseText: '就绪',
      statusText: '',
      historyLoading: false,
      newSessionPending: false,
      entries: [],
      pending: [],
      topTasks: [],
      memoryCommandPending: undefined,
      recapPendingFor: undefined,
    })
  })

  /** 状态行只在「连接中 / busy / 有等待」时可见；用 connecting 让它现身。 */
  const renderIdleLine = () => render(<Composer />)

  it('连接中时优先显示操作回执', () => {
    act(() =>
      useChatStore.setState({
        conn: 'connecting',
        phaseText: '连接中…',
        statusText: '已切换到 plan 模式',
      }),
    )
    renderIdleLine()
    expect(screen.getByText('已切换到 plan 模式')).toBeInTheDocument()
    expect(screen.queryByText('连接中…')).toBeNull()
  })

  it('阶段事件改写 phaseText 后，回执仍留在状态行', () => {
    act(() =>
      useChatStore.setState({
        conn: 'connecting',
        phaseText: '连接中…',
        statusText: '已切换到 plan 模式',
      }),
    )
    renderIdleLine()
    // 连接流程后续只写 phaseText（就绪 / 启动中…）：回执不能被冲掉。
    act(() => useChatStore.setState({ phaseText: '启动中…' }))
    expect(screen.getByText('已切换到 plan 模式')).toBeInTheDocument()
  })

  it('没有回执时才回落到阶段文案', () => {
    act(() =>
      useChatStore.setState({ conn: 'connecting', statusText: '', phaseText: '连接中…' }),
    )
    renderIdleLine()
    expect(screen.getByText('连接中…')).toBeInTheDocument()
  })

  it('busy 臂没有活动条目时用 phaseText 兜底，不显示旧回执', () => {
    act(() =>
      useChatStore.setState({
        conn: 'busy',
        phaseText: 'Waiting for response…',
        statusText: '已切换到 plan 模式',
        turnStartedAt: Date.now(),
      }),
    )
    renderIdleLine()
    const text = document.body.textContent ?? ''
    expect(text).toContain('Waiting for response…')
    expect(text).not.toContain('已切换到 plan 模式')
  })
})

/**
 * 「等待 Host 确认送达…」只对绕 hub 的请求有意义：直连本机没有
 * hub→host 那一跳，host 按健康处理，过了宽限期也照常显示阶段文案。
 */
describe('Composer 状态行：等回执提示只在中继时出现', () => {
  // 已超过 SEND_ACK_GRACE_MS（3s），仍没有受理回执。
  const ACK_OVERDUE_MS = 4_000

  beforeEach(() => {
    vi.clearAllMocks()
    useChatStore.setState({
      sessionId: 's1',
      cwd: '/test/cwd',
      conn: 'busy',
      phaseText: 'Waiting for response…',
      statusText: '',
      historyLoading: false,
      newSessionPending: false,
      entries: [],
      pending: [],
      topTasks: [],
      memoryCommandPending: undefined,
      recapPendingFor: undefined,
      promptAcceptedAt: undefined,
      currentPromptId: undefined,
      // 已经超过 SEND_ACK_GRACE_MS，仍没有受理回执。
      turnStartedAt: Date.now() - ACK_OVERDUE_MS,
    })
  })

  afterEach(() => {
    vi.mocked(transport.getConnectionMode).mockReturnValue('local')
    vi.mocked(transport.isLocalDirect).mockReturnValue(false)
  })

  /** 本端真发一条：transport.prompt 永不 resolve，promptAcceptedAt 保持空
   *  = 「还没拿到受理回执」的窗口。 */
  function sendPendingPrompt() {
    ;(transport.prompt as ReturnType<typeof vi.fn>).mockImplementationOnce(
      () => new Promise(() => {}),
    )
    useChatStore.setState({ conn: 'ready', turnStartedAt: undefined })
    const input = screen.getByRole('textbox')
    fireEvent.change(input, { target: { value: 'hi' } })
    fireEvent.keyDown(input, { key: 'Enter', code: 'Enter' })
    // 宽限期按回合起点算：把本端刚锚定的回合拨回过去。
    act(() => useChatStore.setState({ turnStartedAt: Date.now() - ACK_OVERDUE_MS }))
  }

  it('hub 中继：本端发出、超时无回执 → 提示在等 Host 确认', () => {
    vi.mocked(transport.getConnectionMode).mockReturnValue('hub')
    vi.mocked(transport.isLocalDirect).mockReturnValue(false)
    render(<Composer />)
    sendPendingPrompt()
    expect(screen.getByText('等待 Host 确认送达…')).toBeInTheDocument()
  })

  it('hub 模式本机近路：直连不提示，显示阶段文案', () => {
    vi.mocked(transport.getConnectionMode).mockReturnValue('hub')
    vi.mocked(transport.isLocalDirect).mockReturnValue(true)
    render(<Composer />)
    sendPendingPrompt()
    expect(screen.queryByText('等待 Host 确认送达…')).toBeNull()
    expect(screen.getByText('Waiting for response…')).toBeInTheDocument()
  })

  it('纯 local：直连不提示，显示阶段文案', () => {
    vi.mocked(transport.getConnectionMode).mockReturnValue('local')
    render(<Composer />)
    sendPendingPrompt()
    expect(screen.queryByText('等待 Host 确认送达…')).toBeNull()
    expect(screen.getByText('Waiting for response…')).toBeInTheDocument()
  })

  it('host 自己开跑的回合（队列收养 / 回放）不提示在等回执', () => {
    vi.mocked(transport.getConnectionMode).mockReturnValue('hub')
    vi.mocked(transport.isLocalDirect).mockReturnValue(false)
    // adoptTurn / 回放：currentPromptId 有值、promptAcceptedAt 空，但本端
    // 从没发过这条——不许把 host 开的回合说成「等 Host 确认送达」。
    useChatStore.setState({
      conn: 'busy',
      phaseText: 'Waiting for response…',
      currentPromptId: 'adopted-q',
      promptAcceptedAt: undefined,
      turnStartedAt: Date.now() - ACK_OVERDUE_MS,
    })
    render(<Composer />)
    expect(screen.queryByText('等待 Host 确认送达…')).toBeNull()
    expect(screen.getByText('Waiting for response…')).toBeInTheDocument()
  })
})

/**
 * hub 的 busy 心跳是 1s 一拍；FE 静默 2s 后探一次 HostInfo.lastSeenAgeMs
 * （hub 本机时钟算好的年龄）：新鲜 = host 在思考（不报警），超过 3.5s =
 * 连接中断（状态行改文案）。
 */
describe('Composer 状态行：Host 心跳停了的重连提示', () => {
  // 已超过 SILENCE_PROBE_AFTER_MS（2s），探针该跑了。
  const SILENT_FOR_MS = 2_500
  const hostSeen = (agoMs: number) => ({
    hostId: 'h1',
    hostName: 'H1',
    online: true,
    // hub computes the age on its own clock — never against the browser clock.
    lastSeenAgeMs: agoMs,
  })

  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(transport.getConnectionMode).mockReturnValue('hub')
    vi.mocked(transport.isLocalDirect).mockReturnValue(false)
    vi.mocked(transport.lastLiveEventAt).mockReturnValue(null)
    useChatStore.setState({
      sessionId: 's1',
      cwd: '/test/cwd',
      selectedHostId: 'h1',
      conn: 'busy',
      phaseText: 'Waiting for response…',
      statusText: '',
      historyLoading: false,
      newSessionPending: false,
      entries: [],
      pending: [],
      topTasks: [],
      memoryCommandPending: undefined,
      recapPendingFor: undefined,
      // 已受理：这条不是「等回执」，静默只归心跳探针判断。
      promptAcceptedAt: Date.now(),
      currentPromptId: 'p-1',
      turnStartedAt: Date.now() - SILENT_FOR_MS,
    })
  })

  afterEach(() => {
    vi.mocked(transport.listHosts).mockResolvedValue({ hosts: [] })
    vi.mocked(transport.lastLiveEventAt).mockReturnValue(null)
    vi.mocked(transport.getConnectionMode).mockReturnValue('local')
    vi.mocked(transport.isLocalDirect).mockReturnValue(false)
  })

  it('busy + 静默 + 心跳停住 → 状态行显示连接中断，正在重连', async () => {
    vi.mocked(transport.listHosts).mockResolvedValue({
      hosts: [hostSeen(5_000)],
    })
    render(<Composer />)
    expect(
      await screen.findByText('Host 连接中断，正在重连…'),
    ).toBeInTheDocument()
  })

  it('有活动标签时仍优先显示连接中断（不能让 Thinking… 盖住）', async () => {
    vi.mocked(transport.listHosts).mockResolvedValue({
      hosts: [hostSeen(5_000)],
    })
    useChatStore.setState({
      entries: [
        {
          id: 'th1',
          kind: 'thought',
          text: 'still thinking',
          streaming: true,
          startedAt: Date.now() - 1_000,
        },
      ],
    })
    render(<Composer />)
    expect(
      await screen.findByText('Host 连接中断，正在重连…'),
    ).toBeInTheDocument()
    expect(screen.queryByText('Thinking…')).toBeNull()
  })

  it('心跳 age 新鲜（长时间思考 / 工具调用）→ 不误报断线，保留真实活动', async () => {
    vi.mocked(transport.listHosts).mockResolvedValue({
      hosts: [hostSeen(500)],
    })
    useChatStore.setState({
      entries: [
        {
          id: 'th2',
          kind: 'thought',
          text: 'still thinking',
          streaming: true,
          startedAt: Date.now() - 1_000,
        },
      ],
    })
    render(<Composer />)
    await waitFor(() => expect(transport.listHosts).toHaveBeenCalled())
    expect(screen.queryByText('Host 连接中断，正在重连…')).toBeNull()
    expect(screen.getByText('Thinking…')).toBeInTheDocument()
  })

  it('年龄读数来自 hub 自己的时钟，与本机时间戳无关 → 不误报断线', async () => {
    vi.mocked(transport.listHosts).mockResolvedValue({
      hosts: [hostSeen(500)],
    })
    render(<Composer />)
    await waitFor(() => expect(transport.listHosts).toHaveBeenCalled())
    expect(screen.queryByText('Host 连接中断，正在重连…')).toBeNull()
  })
})

describe('记忆命令状态行（TUI CommandRunning）', () => {
  const pending = (sessionId: string, label = 'Flushing memory…') => ({
    sessionId,
    label,
    startedAt: Date.now(),
  })

  beforeEach(() => {
    vi.clearAllMocks()
    useChatStore.setState({
      sessionId: 's1',
      cwd: '/test/cwd',
      conn: 'ready',
      statusText: '',
      historyLoading: false,
      newSessionPending: false,
      entries: [],
      pending: [],
      topTasks: [],
    })
  })

  it('/flush 在飞 → 状态行出 label；命令结束（清空）后消失', () => {
    useChatStore.setState({ memoryCommandPending: pending('s1') })
    render(<Composer />)
    expect(screen.getByText('Flushing memory…')).toBeInTheDocument()
    act(() => useChatStore.setState({ memoryCommandPending: undefined }))
    expect(screen.queryByText('Flushing memory…')).toBeNull()
  })

  it('命令属于别的会话 → 当前视图不显示它的状态行', () => {
    useChatStore.setState({ memoryCommandPending: pending('other', 'Consolidating memory…') })
    render(<Composer />)
    expect(screen.queryByText('Consolidating memory…')).toBeNull()
  })
})

describe('Composer 访客只读态', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useChatStore.setState({
      hostId: 'h1', runtimeHost: 'h1', selectedHostId: 'h1', runtimes: [runtimeInfo('grok', { modelCatalog: true, modelSwitch: true, permissions: true, sessionModes: true, 'grok.mode': true })],
      sessionId: 'test-sess-1',
      cwd: '/test/cwd',
      conn: 'ready',
      historyLoading: false,
      newSessionPending: false,
      entries: [],
      pending: [],
      focusMode: 'prompt',
    })
    usePromptQueue.setState({ queue: [], sending: false })
  })

  it('输入框禁用：键入 / 回车 / 粘贴都不改草稿、不发送', () => {
    render(<Composer guest />)
    const textarea = screen.getByRole('textbox') as HTMLTextAreaElement
    expect(textarea).toBeDisabled()
    expect(textarea).toHaveAttribute('placeholder', '访客模式')

    fireEvent.change(textarea, { target: { value: '访客输入' } })
    expect(textarea.value).toBe('')

    fireEvent.keyDown(textarea, { key: 'Enter', code: 'Enter' })
    expect(transport.prompt).not.toHaveBeenCalled()

    fireEvent.paste(textarea, { clipboardData: { getData: () => 'pasted' } })
    expect(textarea.value).toBe('')
  })

  it('模型 / 模式底栏禁用，不打开菜单', () => {
    render(<Composer guest />)
    const readOnlyLabels = screen.getAllByTitle(/访客只读/)
    expect(readOnlyLabels).toHaveLength(2)
    for (const btn of readOnlyLabels) expect(btn).toBeDisabled()
  })

  it('有 pending 时显示「正在等待 Human 响应…」并带计时，标明只读', () => {
    useChatStore.setState({
      guestSessionState: {
        sessionState: 'awaiting',
        busy: true,
        awaitingInput: true,
        pendingInput: { kind: 'permission', count: 1, receivedAt: Date.now() - 65_000 },
      },
      refreshGuestStatus: vi.fn(async () => {}),
    } as never)
    render(<Composer guest />)
    const line = screen.getByRole('status')
    expect(line.textContent).toContain('正在等待 Human 响应权限')
    // 计时来自 receivedAt：65 秒前到达 → 至少 1m（不是从挂载时刻从 0 数起）
    expect(line.textContent).toMatch(/1m/)
    // 只读：这一行没有任何可点的东西
    expect(line.querySelector('button')).toBeNull()
  })

  it('没有 pending 时访客复用管理员那套 statusText / 活动标签', () => {
    useChatStore.setState({
      guestSessionState: { sessionState: 'active', busy: true, awaitingInput: false },
      conn: 'busy',
      phaseText: 'Thinking…',
      statusText: '',
      entries: [],
      refreshGuestStatus: vi.fn(async () => {}),
    } as never)
    const { unmount } = render(<Composer guest />)
    // 活动臂与管理员同源：没有活动条目时回退到阶段文案本身
    expect(screen.getByRole('status').textContent).toContain('Thinking…')
    unmount()

    useChatStore.setState({
      guestSessionState: {
        sessionState: 'idle',
        busy: false,
        awaitingInput: false,
      },
      conn: 'connecting',
      phaseText: '只读 · 历史',
      statusText: '',
      refreshGuestStatus: vi.fn(async () => {}),
    } as never)
    render(<Composer guest />)
    // 空闲 + connecting → 管理员的空闲臂同样走阶段文案
    expect(screen.getByRole('status').textContent).toContain('只读 · 历史')
  })

  it('回放中不被「等 Human」盖住（那条是上一个会话的残留读数）', () => {
    useChatStore.setState({
      guestSessionState: {
        sessionState: 'awaiting',
        busy: true,
        awaitingInput: true,
        pendingInput: { kind: 'permission', count: 1 },
      },
      historyLoading: true,
      refreshGuestStatus: vi.fn(async () => {}),
    } as never)
    render(<Composer guest />)
    const line = screen.getByRole('status')
    expect(line.textContent).toContain('回放中')
    expect(line.textContent).not.toContain('Human')
  })

  it('访客渲染期间会去拉一次状态（管理员不拉）', () => {
    const refresh = vi.fn(async () => {})
    useChatStore.setState({
      guestSessionState: undefined,
      refreshGuestStatus: refresh,
    } as never)
    const { unmount } = render(<Composer guest />)
    expect(refresh).toHaveBeenCalled()
    unmount()

    refresh.mockClear()
    render(<Composer />)
    expect(refresh).not.toHaveBeenCalled()
  })
})

describe('Composer 底栏窄屏布局', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    useChatStore.setState({
      hostId: 'h1', runtimeHost: 'h1', selectedHostId: 'h1', runtimes: [runtimeInfo('grok', { modelCatalog: true, modelSwitch: true, permissions: true, sessionModes: true, 'grok.mode': true })],
      sessionId: 'session-A',
      cwd: '/test/cwd',
      conn: 'busy',
      historyLoading: false,
      newSessionPending: false,
      entries: [],
      pending: [],
      permissionMode: 'always-approve',
    })
    useChatStore.setState({
      runtimeModeSnapshot: { scope: workspaceScope(useChatStore.getState()), permission: 'always-approve', plan: false },
    })
    vi.mocked(transport.runtimeModes).mockResolvedValue({
      permission: 'always-approve',
      plan: false,
      planDuringTurn: true,
      options: [
        { value: 'normal', name: 'Normal', duringTurn: true },
        { value: 'auto', name: '帮我审批', duringTurn: true },
        { value: 'always-approve', name: 'Always-Approve', unrestricted: true, duringTurn: true },
      ],
    })
    usePromptQueue.setState({ queue: [], sending: false })
  })

  it.each([true, false])('Grok 恢复后权限按钮出现时保留 Agent 和模型，按会话信息能力决定能否点击（%s）', async (sessionInfo) => {
    const modelName = 'DeepSeek V4.1 Flash · WorkBuddy'
    const grok = runtimeInfo('grok', { modelCatalog: true, permissions: true, sessionModes: true, 'grok.mode': true, sessionInfo })
    useChatStore.setState({
      runtimes: [runtimeInfo('codex'), { ...grok, name: 'Grok Build' }],
      sessions: [{ sessionId: 'session-A', runtimeId: 'grok' }],
      runtimeChoice: 'codex', historyLoading: true, modelName, reasoningEffort: 'max', planMode: false,
      modelCatalogScope: undefined,
    })
    useChatStore.setState({
      runtimeModeSnapshot: { scope: workspaceScope(useChatStore.getState()), permission: 'always-approve', plan: false },
    })
    vi.mocked(transport.runtimeModels).mockResolvedValueOnce({
      currentModelId: 'flash', reasoningEffort: 'max', availableModels: [{ modelId: 'flash', name: modelName }],
    })
    render(<Composer />)
    expect(screen.getByText('Grok Build')).toBeVisible()
    expect(screen.queryByTitle(/当前模式/)).toBeNull()
    await act(async () => useChatStore.setState({ historyLoading: false }))
    expect(screen.getByTitle(/当前模式: always-approve/)).toBeVisible()
    expect(screen.getByRole('button', { name: /DeepSeek.*WorkBuddy.*max/ })).toBeVisible()
    const agent = screen.getByText('Grok Build')
    expect(agent).toBeVisible()
    expect(!!agent.closest('button')).toBe(sessionInfo)
  })

  it('模型槽不设固定宽度，空间不足时才收缩；权限模式标签保持不收缩', () => {
    useChatStore.setState({ modelName: 'grok-4.5', reasoningEffort: 'high' } as never)
    render(<Composer />)
    const modelBtn = screen.getByTitle(/grok-4\.5 \(high\) · 点击切换模型/)
    const modelSlot = modelBtn.parentElement
    expect(modelSlot?.className).toContain('min-w-0')
    expect(modelSlot?.className).toContain('shrink')
    expect(modelSlot?.className).not.toContain('shrink-0')
    expect(modelBtn.className).not.toContain('max-w-[220px]')

    // 压缩时名字单独截断，思考强度后缀保持完整渲染。
    expect(modelBtn.textContent).toContain('grok-4.5')
    expect(modelBtn.textContent).toContain('(high)')

    const modeBtn = screen.getByTitle(/当前模式: always-approve/)
    expect(modeBtn.parentElement?.className).toContain('shrink-0')
  })
})
