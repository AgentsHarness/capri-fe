// @vitest-environment node
import { connectedRuntime } from '../../test/runtime'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { transport } from '../../api/client'
import { activeModel, readModels } from './modelCatalog'
import { changeRuntimeMode } from './runtimeModes'
import { workspaceScope } from './workspace'
import { useChatStore } from '../chat'

vi.mock('../../api/client', () => ({
  transport: {
    newSession: vi.fn(),
    runtimeModels: vi.fn(),
    setModel: vi.fn(),
    providers: { grok: { setDefaultModel: vi.fn() } },
    gitInfo: vi.fn(),
    sessionResume: vi.fn(),
    sessionStats: vi.fn(),
    loadSessionHistory: vi.fn(),
    goalStatus: vi.fn().mockResolvedValue({ goal: null }),
    queueStatus: vi.fn(),
    status: vi.fn(),
    onEvent: vi.fn(() => () => {}),
    getConnectionMode: vi.fn(() => 'local'),
    connect: vi.fn(),
    disconnect: vi.fn(),
    prefsOrigin: vi.fn(() => ''),
    getPrefs: vi.fn(),
    putPrefs: vi.fn(),
    prompt: vi.fn(),
  },
}))

const NEW_SID = 's-new'
const catalog = { currentModelId: 'grok-4', reasoningEffort: 'high', availableModels: [
  { modelId: 'grok-4', name: 'Grok 4', defaultEffort: 'high', reasoningEfforts: ['high', 'low'] },
  { modelId: 'other', name: 'Other', reasoningEfforts: ['low', 'high'] },
] }

describe('空状态选的模型随新会话下发', () => {
  beforeEach(async () => {
    vi.clearAllMocks()
    useChatStore.setState({
      ...connectedRuntime('grok', { modelPreview: true, modelSwitch: true, modelCatalog: true, reasoningEffort: true, sessionModes: true }), conn: 'ready',
      sessionId: undefined, turnStartedAt: undefined,
      currentModelId: undefined, modelName: undefined, reasoningEffort: undefined,
      cwd: undefined, emptyCwd: '/selected',
      entries: [],
      pending: [],
      historyLoading: false,
      pendingModel: undefined, pendingMode: undefined, models: [],
    })
    vi.mocked(transport.runtimeModels).mockResolvedValue(catalog)
    await readModels(useChatStore.getState, useChatStore.setState)
    vi.mocked(transport.newSession).mockResolvedValue({ sessionId: NEW_SID, runtimeId: 'grok', models: catalog })
    vi.mocked(transport.setModel).mockResolvedValue({ ok: true } as never)
    vi.mocked(transport.providers.grok.setDefaultModel).mockResolvedValue({ ok: true } as never)
    vi.mocked(transport.gitInfo).mockResolvedValue({ branch: 'b' } as never)
  })

  afterEach(() => {
    useChatStore.getState().stopTopTaskPolling()
  })

  it('Codex 草稿调整强度保留 Fast，显式关闭后随新会话传 false', async () => {
    const preview = { currentModelId: 'astra', reasoningEffort: 'high', availableModels: [
      { modelId: 'astra', name: 'Astra', supportsFast: true, reasoningEfforts: ['high', 'persistent'] },
    ] }
    useChatStore.setState({ ...connectedRuntime('codex', {
      modelPreview: true, modelSwitch: true, modelCatalog: true, reasoningEffort: true,
    }), sessionId: undefined })
    vi.mocked(transport.runtimeModels).mockResolvedValue(preview)
    const { getState, setState } = useChatStore
    await readModels(getState, setState)
    await getState().setModel('astra', 'high', { fast: true })
    await getState().setModel('astra', 'persistent')
    expect(getState().pendingModel).toMatchObject({ fast: true, reasoningEffort: 'persistent' })
    await getState().setModel('astra', undefined, { fast: false })
    vi.mocked(transport.newSession).mockResolvedValueOnce({ sessionId: NEW_SID, runtimeId: 'codex',
      models: { ...preview, reasoningEffort: 'persistent' } })
    await getState().newSession()
    expect(transport.newSession).toHaveBeenCalledWith(expect.objectContaining({
      runtimeModel: 'astra', runtimeEffort: 'persistent', runtimeFast: false,
    }))
  })

  it('Pi 创建时携带模型和强度，采用 Host 返回的工作目录，不写入 Grok 默认模型', async () => {
    vi.mocked(transport.runtimeModels).mockResolvedValue({ availableModels: [{ modelId: 'local/test', name: 'Test', reasoningEfforts: ['low'] }] })
    const sessionId = `pi_${'3'.repeat(32)}`
    vi.mocked(transport.newSession).mockResolvedValueOnce({ sessionId, cwd: '/home/pi', models: { currentModelId: 'local/test', reasoningEffort: 'low', availableModels: [{ modelId: 'local/test', name: 'Test', reasoningEfforts: ['low'] }] } })
    useChatStore.setState({
      hostId: 'home',
      runtimeHost: 'home',
      runtimeChoice: 'pi', runtimes: [{ id: 'pi', name: 'Pi', available: true, capabilities: { modelPreview: true, modelSwitch: true, reasoningEffort: true } }],
      pendingModel: { modelId: 'local/test', reasoningEffort: 'low' },
    })
    await useChatStore.getState().newSession()
    expect(transport.newSession).toHaveBeenCalledWith({
      runtimeId: 'pi', cwd: '/selected', runtimeModel: 'local/test', runtimeEffort: 'low',
    })
    expect(useChatStore.getState()).toMatchObject({ sessionId, cwd: '/home/pi', pendingModel: undefined })
    expect(transport.providers.grok.setDefaultModel).not.toHaveBeenCalled()
    expect(transport.setModel).not.toHaveBeenCalled()
  })

  it('回到空态清掉原会话的选择和窗口，读取新目录后可继续选模型', async () => {
    useChatStore.setState({ sessionId: 'old', currentModelId: 'grok-4', reasoningEffort: 'high',
      models: useChatStore.getState().models.map((row) => ({ ...row, contextWindowSelection: 100 })) })
    useChatStore.getState().resetToEmpty()
    expect(useChatStore.getState().currentModelId).toBeUndefined()
    expect(useChatStore.getState().models).toEqual([])
    await readModels(useChatStore.getState, useChatStore.setState)
    await useChatStore.getState().setModel('grok-4', 'low')
    expect(useChatStore.getState().pendingModel).toMatchObject({ modelId: 'grok-4', reasoningEffort: 'low' })
  })

  it.each(['setEmptyCwd', 'resetToEmpty'] as const)('%s 选择和更换目录后，首条消息沿用草稿权限、模型和强度', async (selectDir) => {
    const { getState, setState } = useChatStore
    getState().resetToEmpty()
    await readModels(getState, setState)
    await getState().setModel('other', 'low')
    const mode = { permission: 'read-only', plan: true }
    await changeRuntimeMode(getState, setState, workspaceScope(getState()), mode)

    getState()[selectDir]('/first')
    getState()[selectDir]('/second')
    expect(activeModel(getState())?.modelId).toBe('other')
    expect(getState().reasoningEffort).toBe('low')
    vi.mocked(transport.newSession).mockResolvedValueOnce({
      sessionId: NEW_SID, runtimeId: 'grok', models: { ...catalog, currentModelId: 'other', reasoningEffort: 'low' },
    })
    await getState().send('hello')
    expect(transport.newSession).toHaveBeenCalledWith(expect.objectContaining({
      cwd: '/second', runtimeMode: mode, runtimeModel: 'other', runtimeEffort: 'low',
    }))
    expect(transport.prompt).toHaveBeenCalledOnce()
  })

  it('选择目录不会恢复已失效的草稿权限和模型列表', async () => {
    const { getState, setState } = useChatStore
    await getState().setModel('other', 'low')
    await changeRuntimeMode(getState, setState, workspaceScope(getState()), { permission: 'full' })
    setState({ workspaceEpoch: (getState().workspaceEpoch ?? 0) + 1 })
    getState().setEmptyCwd('/other')
    expect(getState().pendingMode).toBeUndefined()
    expect(activeModel(getState())).toBeUndefined()
  })

  it('创建时带上待选模型，锚定后清空 pendingModel', async () => {
    await useChatStore.getState().setModel('grok-4', undefined)
    expect(transport.setModel).not.toHaveBeenCalled()
    expect(useChatStore.getState().pendingModel).toEqual({
      modelId: 'grok-4',
      reasoningEffort: 'high',
    })

    await useChatStore.getState().newSession()

    expect(transport.newSession).toHaveBeenCalledWith(expect.objectContaining({ runtimeModel: 'grok-4', runtimeEffort: 'high' }))
    expect(transport.setModel).not.toHaveBeenCalled()
    expect(useChatStore.getState().sessionId).toBe(NEW_SID)
    expect(useChatStore.getState().pendingModel).toBeUndefined()
    expect(useChatStore.getState().modelName).toBe('Grok 4')
  })

  it('未声明模型记忆能力时仍可单独选择本次的模型', async () => {
    await useChatStore.getState().setModel('grok-4', 'low')

    await useChatStore.getState().newSession()

    expect(transport.newSession).toHaveBeenCalledWith(expect.objectContaining({ runtimeModel: 'grok-4', runtimeEffort: 'low' }))
    expect(transport.providers.grok.setDefaultModel).not.toHaveBeenCalled()
  })

  it('没选过模型 → 建会话不发切换请求', async () => {
    await useChatStore.getState().newSession()
    expect(transport.setModel).not.toHaveBeenCalled()
    expect(transport.providers.grok.setDefaultModel).not.toHaveBeenCalled()
  })

  it('运行时归属未确认时拒绝创建会话', async () => {
    useChatStore.setState({ runtimeHost: 'different' })
    await useChatStore.getState().send('hello')
    expect(transport.newSession).not.toHaveBeenCalled()
    expect(transport.prompt).not.toHaveBeenCalled()
  })

  it('空状态选模型后直接发第一条消息 → 先切模型再发 prompt', async () => {
    vi.mocked(transport.prompt).mockResolvedValue(undefined as never)
    await useChatStore.getState().setModel('grok-4', undefined)

    await useChatStore.getState().send('hello world')

    expect(transport.newSession).toHaveBeenCalledWith(expect.objectContaining({ runtimeModel: 'grok-4', runtimeEffort: 'high' }))
    expect(transport.setModel).not.toHaveBeenCalled()
    expect(transport.prompt).toHaveBeenCalledTimes(1)
    // 顺序才是关键：模型必须在回合开跑之前落到会话上。
    const creationOrder = vi.mocked(transport.newSession).mock.invocationCallOrder[0]
    const promptOrder = vi.mocked(transport.prompt).mock.invocationCallOrder[0]
    expect(creationOrder).toBeLessThan(promptOrder)
  })
})
