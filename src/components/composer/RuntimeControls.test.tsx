import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'

vi.mock('../../api/client', () => ({
  transport: {
    runtimeModels: vi.fn(),
    prefsOrigin: () => 'https://hub.test',
    reportViewingSession: vi.fn(),
    runtimeModes: vi.fn(),
    setModel: vi.fn(async () => ({})),
    onEvent: vi.fn(() => () => {}),
  },
}))

import { transport } from '../../api/client'
import { useChatStore } from '../../store/chat'
import { usePins } from '../../store/historyPins'
import { agentDefaultKey } from '../../store/prefsEntries'
import { chooseRuntime } from '../../store/chat/runtimes'
import { useModeMenu } from './useModeMenu'
import { RuntimeControls } from './RuntimeControls'

const CATALOG = {
  currentModelId: 'openai/gpt-5',
  reasoningEffort: 'high',
  availableModels: [
    { modelId: 'openai/gpt-5', name: 'GPT-5', reasoningEfforts: ['low', 'high'] },
    { modelId: 'anthropic/claude', name: 'Claude' },
  ],
}

beforeEach(() => {
  usePins.setState({ entries: {} })
  vi.mocked(transport.runtimeModels).mockReset().mockResolvedValue(CATALOG)
  vi.mocked(transport.setModel).mockClear()
  useChatStore.setState({
    mode: 'local',
    conn: 'ready', hostId: 'test', runtimeHost: 'test', runtimeChoice: 'pi', selectedHostId: undefined, historyLoading: false,
    sessions: [{ sessionId: 's1', runtimeId: 'pi' }], models: [], modelCatalogScope: undefined, modelWriting: undefined,
    currentModelId: undefined, modelName: undefined, reasoningEffort: undefined,
    sessionId: 'pi_0123456789abcdef0123456789abcdef',
    pendingModel: undefined, pendingMode: undefined,
    refreshSessionStats: vi.fn(),
    runtimes: [
      {
        id: 'pi',
        name: 'pi',
        available: true,
        capabilities: { modelSwitch: true, modelCatalog: true, modelPreview: true, reasoningEffort: true, sessionInfo: false },
      },
    ],
  })
})

describe('RuntimeControls', () => {
  it('空白草稿跟随 Hub 更新同一默认模型的档位，不改变当前会话', async () => {
    useChatStore.setState({ mode: 'hub', sessionId: undefined })
    const key = agentDefaultKey('test', 'pi', 'model')
    const sync = (reasoningEffort: string, at: number) => act(() => {
      const pair = { modelId: 'openai/gpt-5', reasoningEffort }
      usePins.getState().absorb({ entries: { [key]: { v: JSON.stringify(pair), site: 'other', at } } })
    })
    sync('low', 1)
    render(<RuntimeControls runtimeId="pi" guest={false} />)
    expect(await screen.findByRole('button', { name: /GPT-5.*low/ })).toBeEnabled()
    sync('high', 2)
    expect(await screen.findByRole('button', { name: /GPT-5.*high/ })).toBeEnabled()
    expect(transport.setModel).not.toHaveBeenCalled()
  })

  it('Codex 草稿关闭权限菜单后选目录，仍显示手动选择的权限', async () => {
    const runtime = useChatStore.getState().runtimes![0]
    useChatStore.setState({ sessionId: undefined, runtimeChoice: 'codex', emptyCwd: undefined,
      runtimes: [{ ...runtime, id: 'codex', capabilities: { sessionModes: true } }] })
    vi.mocked(transport.runtimeModes).mockResolvedValue({ permission: 'workspace-write', options: [] })
    const modes = renderHook(() => useModeMenu())
    act(() => modes.result.current.setModeOpen(true))
    await waitFor(() => expect(modes.result.current.currentPermId).toBe('workspace-write'))
    act(() => modes.result.current.switchPerm('read-only'))
    act(() => useChatStore.getState().setEmptyCwd('/project'))
    expect(modes.result.current.currentPermId).toBe('read-only')
  })

  it.each(['codex', 'dsh'])('%s 回放仅用预览目录补全名称，保留会话选中的模型和档位', async runtimeId => {
    const runtime = useChatStore.getState().runtimes![0]
    const sessionId = runtimeId + '_0123456789abcdef0123456789abcdef'
    const id = runtimeId === 'dsh' ? '["provider","model-id"]' : 'model-id'
    useChatStore.setState({ sessionId, runtimeChoice: runtimeId, sessions: [{ sessionId, runtimeId }],
      runtimes: [{ ...runtime, id: runtimeId, capabilities: { ...runtime.capabilities, deferModelPreview: true } }], currentModelId: id, modelName: id, reasoningEffort: 'high' })
    vi.mocked(transport.runtimeModels).mockResolvedValueOnce({ currentModelId: 'other', reasoningEffort: 'low',
      availableModels: [{ modelId: 'other', name: 'Other' }, { modelId: id, name: 'Saved model' }] })
    render(<RuntimeControls runtimeId={runtimeId} sessionId={sessionId} guest={false} />)
    expect(await screen.findByRole('button', { name: /Saved model.*high/ })).toBeEnabled()
    expect(transport.runtimeModels).toHaveBeenCalledWith(runtimeId)
    expect(useChatStore.getState()).toMatchObject({ currentModelId: id, reasoningEffort: 'high', models: [] })
  })

  it.each(['codex', 'dsh'])('%s 浏览历史只在展开对应菜单时请求模型和权限', async (runtimeId) => {
    const runtime = useChatStore.getState().runtimes![0]
    const sessionId = runtimeId + '_0123456789abcdef0123456789abcdef'
    useChatStore.setState({ sessionId, runtimeChoice: runtimeId, sessions: [{ sessionId, runtimeId }],
      runtimes: [{ ...runtime, id: runtimeId, capabilities: { ...runtime.capabilities, sessionModes: true, deferModelPreview: true } }] })
    vi.mocked(transport.runtimeModes).mockReset().mockResolvedValue({ permission: 'ask', options: [] })
    const modes = renderHook(() => useModeMenu())
    render(<RuntimeControls runtimeId={runtimeId} sessionId={sessionId} guest={false} />)
    expect(transport.runtimeModels).not.toHaveBeenCalled()
    expect(transport.runtimeModes).not.toHaveBeenCalled()
    expect(modes.result.current.disabled).toBe(false)
    act(() => modes.result.current.setModeOpen(true))
    await waitFor(() => expect(modes.result.current.currentPermId).toBe('ask'))
    expect(transport.runtimeModes).toHaveBeenCalledWith(runtimeId, sessionId)
    expect(transport.runtimeModels).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '选择模型' }))
    await waitFor(() => expect(transport.runtimeModels).toHaveBeenCalledWith(runtimeId, sessionId))
    act(() => useChatStore.setState({ sessionId: undefined }))
    expect(modes.result.current.modeOpen).toBe(false)
    expect(transport.runtimeModels).toHaveBeenCalledTimes(1)
    expect(transport.runtimeModes).toHaveBeenCalledTimes(1)
  })

  it('目录加载前回显当前会话的模型和档位，切换到空会话或其他设备时不串用', () => {
    useChatStore.setState({ sessionId: 's1', historyLoading: true, currentModelId: 'p/model', modelName: 'Restored', reasoningEffort: 'high' })
    const card = <RuntimeControls runtimeId="pi" sessionId="s1" guest={false} />
    const view = render(card)
    expect(screen.getByRole('button', { name: /Restored\s*\(high\)/ })).toBeDisabled()
    act(() => useChatStore.setState({ selectedHostId: 'other' }))
    expect(screen.queryByText('Restored')).toBeNull()
    act(() => useChatStore.setState({ sessionId: undefined, selectedHostId: undefined }))
    view.rerender(<RuntimeControls runtimeId="pi" guest={false} />)
    expect(screen.queryByText('Restored')).toBeNull()
    expect(screen.getByRole('button', { name: /读取模型/ })).toBeDisabled()
    expect(transport.runtimeModels).not.toHaveBeenCalled()
  })

  it('模型槽与 grok 底栏同款：caption 显示「模型名 (档位)」，不是原生 select', async () => {
    render(<RuntimeControls runtimeId="pi" sessionId="pi_0123456789abcdef0123456789abcdef" guest={false} />)
    const btn = await screen.findByRole('button', { name: /GPT-5\s*\(high\)/ })
    expect(btn).toBeInTheDocument()
    expect(document.querySelector('select')).toBeNull()
  })

  it('点 caption 打开模型列表和当前模型的强度条', async () => {
    render(<RuntimeControls runtimeId="pi" sessionId="pi_0123456789abcdef0123456789abcdef" guest={false} />)
    fireEvent.click(await screen.findByRole('button', { name: /GPT-5\s*\(high\)/ }))
    expect(await screen.findByRole('slider')).toHaveValue('1')
    expect(screen.getByText('Claude')).toBeInTheDocument()
  })

  it('按强度排列 Pi 档位，切换到另一行的 off 时提交该模型和原始档位', async () => {
    const catalog = {
      ...CATALOG,
      availableModels: [
        CATALOG.availableModels[0],
        { modelId: 'p/other/flash', name: 'Flash', defaultEffort: 'low', reasoningEfforts: ['max', 'low', 'high', 'off'] },
      ],
    }
    vi.mocked(transport.runtimeModels).mockResolvedValueOnce(catalog)
    const switched = { ...catalog, currentModelId: 'p/other/flash', reasoningEffort: 'low' }
    vi.mocked(transport.setModel).mockResolvedValueOnce({ models: switched })
      .mockResolvedValueOnce({ models: { ...switched, reasoningEffort: 'off' } })
    useChatStore.setState({ sessionId: 's1' })
    render(<RuntimeControls runtimeId="pi" sessionId="s1" guest={false} />)
    fireEvent.click(await screen.findByRole('button', { name: /GPT-5\s*\(high\)/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Flash' }))
    await waitFor(() => expect(screen.getByRole('slider')).toHaveAttribute('max', '3'))
    expect(transport.setModel).toHaveBeenCalledWith('p/other/flash', 'low', 's1')
    fireEvent.change(screen.getByRole('slider'), { target: { value: '0' } })
    expect(transport.setModel).toHaveBeenCalledWith('p/other/flash', 'off', 's1')
    await waitFor(() => expect(screen.getByRole('slider')).toHaveAttribute('aria-valuetext', 'off'))
  })

  it('空白 Grok 对话打开菜单时才读模型，切换到 Pi 后自动预读', async () => {
    const pi = useChatStore.getState().runtimes![0]
    const grok = { ...pi, id: 'grok', name: 'Grok Build', capabilities: { ...pi.capabilities, deferModelPreview: true, catalogRuntimeScoped: true } }
    useChatStore.setState({ sessionId: undefined, runtimeChoice: 'grok', runtimes: [grok, pi] })
    vi.mocked(transport.runtimeModels).mockResolvedValueOnce({
      currentModelId: 'workbuddy/flash', reasoningEffort: 'max',
      availableModels: [...CATALOG.availableModels, { modelId: 'workbuddy/flash', name: 'Flash', reasoningEfforts: ['max'] }],
    })
    const view = render(<RuntimeControls runtimeId="grok" guest={false} />)
    expect(transport.runtimeModels).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '选择模型' }))
    const picker = await screen.findByTitle(/Flash.*max.*点击切换模型/)
    expect(picker).toBeEnabled()
    fireEvent.click(picker)
    expect(useChatStore.getState().currentModelId).toBe('workbuddy/flash')
    act(() => useChatStore.setState(s => chooseRuntime(s, 'pi')))
    view.rerender(<RuntimeControls runtimeId="pi" guest={false} />)
    expect(screen.queryByText('Flash')).toBeNull()
    expect(await screen.findByRole('button', { name: /GPT-5.*high/ })).toBeEnabled()
    expect(useChatStore.getState().currentModelId).toBe('openai/gpt-5')
    expect(transport.runtimeModels).toHaveBeenCalledTimes(2)
    expect(transport.setModel).not.toHaveBeenCalled()
  })

  it('新对话预读失败时点击底栏可重试并恢复默认选中项', async () => {
    useChatStore.setState({ sessionId: undefined })
    vi.mocked(transport.runtimeModels).mockRejectedValueOnce(new Error('读取模型失败'))
    render(<RuntimeControls runtimeId="pi" guest={false} />)
    fireEvent.click(await screen.findByRole('button', { name: /读取模型失败.*重试/ }))
    expect(await screen.findByRole('button', { name: /GPT-5.*high/, pressed: true })).toBeEnabled()
    expect(transport.runtimeModels).toHaveBeenCalledTimes(2)
  })

  it('新对话选择无档位模型时清除原模型的推理强度', async () => {
    useChatStore.setState({ sessionId: undefined })
    render(<RuntimeControls runtimeId="pi" guest={false} />)
    fireEvent.click(await screen.findByRole('button', { name: /GPT-5.*high/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Claude' }))
    expect(screen.getByRole('button', { name: 'Claude' })).toBeInTheDocument()
    expect(useChatStore.getState().pendingModel).toEqual({ modelId: 'anthropic/claude' })
  })

  it('点别的模型行 → 走该 runtime 的 set_model', async () => {
    render(<RuntimeControls runtimeId="pi" sessionId="pi_0123456789abcdef0123456789abcdef" guest={false} />)
    fireEvent.click(await screen.findByRole('button', { name: /GPT-5\s*\(high\)/ }))
    fireEvent.click(await screen.findByText('Claude'))
    await waitFor(() =>
      expect(transport.setModel).toHaveBeenCalledWith(
        'anthropic/claude',
        undefined,
        'pi_0123456789abcdef0123456789abcdef',
      ),
    )
  })

  it('π 菜单不出现「设为默认（写 config.toml）」', async () => {
    render(<RuntimeControls runtimeId="pi" sessionId="pi_0123456789abcdef0123456789abcdef" guest={false} />)
    fireEvent.click(await screen.findByRole('button', { name: /GPT-5\s*\(high\)/ }))
    await screen.findByRole('dialog', { name: '切换模型' })
    expect(screen.queryByText(/设为默认/)).toBeNull()
  })
})

it('Esc 先关闭菜单，保留输入框草稿和所在回合', async () => {
  const owner = vi.fn()
  useChatStore.setState({ sessionId: 's1' })
  render(<div onKeyDown={owner}><textarea aria-label="draft" defaultValue="keep" /><RuntimeControls runtimeId="pi" sessionId="s1" guest={false} /></div>)
  fireEvent.click(await screen.findByRole('button', { name: /GPT-5\s*\(high\)/ }))
  await screen.findByRole('button', { name: 'Claude' })
  const draft = screen.getByRole('textbox')
  fireEvent.keyDown(draft, { key: 'Escape' })
  expect(screen.queryByRole('button', { name: 'Claude' })).toBeNull()
  expect(owner).not.toHaveBeenCalled()
  expect(draft).toHaveValue('keep')
})

it('菜单和 /model 使用相同的 HTTP 正文、会话范围和一次确认回显', async () => {
  const { toolsRpc } = await import('../../api/rpc/tools')
  const { matchSlash } = await import('../../commands/registry')
  const writes: { url: string; body: unknown; key?: string }[] = []
  const switched = { ...CATALOG, currentModelId: 'anthropic/claude', reasoningEffort: '' }
  const client = {
    url: (url: string) => url,
    fetch: async (url: string, init: RequestInit, opts: { idempotencyKey?: string }) => {
      writes.push({ url, body: JSON.parse(String(init.body)), key: opts.idempotencyKey })
      return Response.json({ ok: true, models: switched })
    },
  } as unknown as import('../../api/transport').TransportCore
  vi.mocked(transport.setModel).mockImplementation(toolsRpc.setModel.bind(client))
  for (const entry of ['menu', 'slash']) {
    useChatStore.setState({ sessionId: 's1', entries: [], models: [], modelCatalogScope: undefined })
    const view = render(<RuntimeControls runtimeId="pi" sessionId="s1" guest={false} />)
    const button = await screen.findByRole('button', { name: /GPT-5\s*\(high\)/ })
    if (entry === 'menu') {
      fireEvent.click(button)
      fireEvent.click(await screen.findByRole('button', { name: 'Claude' }))
    } else {
      await act(async () => { await matchSlash('/model')!.cmd.run('anthropic/claude') })
    }
    expect(await screen.findByRole('button', { name: 'Claude' })).toBeEnabled()
    expect(useChatStore.getState().entries).toMatchObject([{ kind: 'session_event', text: expect.stringContaining('Claude') }])
    view.unmount()
  }
  expect(writes).toEqual(Array(2).fill({ url: '/api/set-model', body: { sessionId: 's1', modelId: 'anthropic/claude' }, key: expect.any(String) }))
  expect(writes[0].key).not.toBe(writes[1].key)
})

it('恢复模型时保留与高亮一致的目录原始档位，切窗口不退回默认值', async () => {
  const models = {
    currentModelId: 'custom', reasoningEffort: 'XHIGH', availableModels: [{
      modelId: 'custom', name: 'Custom', defaultEffort: 'low', reasoningEfforts: ['low', 'x_high'],
      contextWindows: [128000, 256000], contextWindowSelection: 128000,
    }],
  }
  vi.mocked(transport.runtimeModels).mockResolvedValue(models)
  vi.mocked(transport.setModel).mockResolvedValue({ models: { ...models, reasoningEffort: 'x_high' } })
  useChatStore.setState({ sessionId: 's1' })
  render(<RuntimeControls runtimeId="pi" sessionId="s1" guest={false} />)
  fireEvent.click(await screen.findByRole('button', { name: /Custom/ }))
  fireEvent.click(await screen.findByRole('button', { name: '256k' }))
  await waitFor(() => expect(transport.setModel).toHaveBeenCalledWith('custom', 'x_high', 's1', 256000))
})
