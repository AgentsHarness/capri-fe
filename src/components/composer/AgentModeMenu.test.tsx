import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { transport } from '../../api/client'
import { CAPABILITY_VERSION } from '../../api/types/session.generated'
import { useChatStore } from '../../store/chat'
import { workspaceScope } from '../../store/chat/workspace'
import { canChooseAgentPreset } from '../../store/chat/runtimeModes'
import { Composer } from './Composer'

vi.mock('../../api/client', () => ({
  transport: {
    getConnectionMode: () => 'hub',
    isLocalDirect: () => false,
    lastLiveEventAt: () => undefined,
    listHosts: async () => ({ hosts: [] }),
    prefsOrigin: () => 'https://hub.test',
    putPrefs: async (prefs: unknown) => ({ prefs }),
    getPrefs: vi.fn(),
    reportViewingSession: vi.fn(),
    onEvent: vi.fn(),
    runtimeModes: vi.fn(),
    setRuntimeMode: vi.fn(),
    runtimeModels: vi.fn().mockResolvedValue({ availableModels: [] }),
    newSession: vi.fn(),
    prompt: vi.fn(),
    sessionState: vi.fn(),
    status: vi.fn(),
    workspaceGitInfo: vi.fn().mockResolvedValue({ isRepo: false }),
    providers: { grok: { setMode: vi.fn() } },
  },
}))

const ocModes = {
  permission: 'default',
  agentPreset: 'build',
  options: [
    { value: 'default', name: 'Default', duringTurn: true },
    { value: 'ask', name: 'Ask', duringTurn: true },
    { value: 'full-access', name: 'Full Access', duringTurn: true, unrestricted: true },
  ],
  agentPresets: [
    { id: 'build', name: 'Build', description: 'Default agent', supportsPlan: false },
    { id: 'plan', name: 'Plan', description: 'Read-only planning', supportsPlan: false },
    { id: 'reviewer', name: 'Reviewer', description: 'Custom review agent', color: '#22c55e', supportsPlan: false },
  ],
}

function setupOpenCode(overrides: Record<string, unknown> = {}) {
  const runtime = {
    id: 'opencode',
    name: 'OpenCode',
    available: true,
    capabilityVersion: CAPABILITY_VERSION,
    capabilities: {
      sessionModes: true,
      permissions: true,
      agentPresets: true,
      agentPresetSwitch: true,
      modelCatalog: true,
      modelPreview: true,
    },
  }
  useChatStore.setState({
    mode: 'hub',
    hostId: 'h',
    runtimeHost: 'h',
    selectedHostId: 'h',
    runtimes: [runtime],
    runtimeChoice: 'opencode',
    sessions: [{ sessionId: 'oc-1', runtimeId: 'opencode' }],
    sessionId: 'oc-1',
    cwd: '/repo',
    emptyCwd: '/repo',
    conn: 'ready',
    historyLoading: false,
    newSessionPending: false,
    pendingMode: undefined,
    modeWriting: undefined,
    runtimeModeSnapshot: undefined,
    runtimeModeRevision: 0,
    modelName: 'DeepSeek',
    currentModelId: 'magpie/deepseek',
    models: [],
    refreshGitInfo: vi.fn(),
    refreshRunningTasks: vi.fn(),
    ...overrides,
  })
}

describe('Composer AgentModeMenu', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(transport.runtimeModes).mockResolvedValue(ocModes)
  })

  it('renders agent mode control next to permissions, switches Build -> Plan -> custom, and keeps menus mutually exclusive', async () => {
    setupOpenCode()
    let activePreset = 'build'
    vi.mocked(transport.runtimeModes).mockImplementation(async () => ({ ...ocModes, agentPreset: activePreset }))
    vi.mocked(transport.setRuntimeMode).mockImplementation(async (_r, _s, patch) => {
      if (patch.agentPreset) activePreset = patch.agentPreset
      return { ...ocModes, agentPreset: activePreset }
    })
    render(<Composer />)

    const agentBtn = await screen.findByRole('button', { name: 'Build' })
    const permBtn = await screen.findByRole('button', { name: 'default' })
    expect(agentBtn.compareDocumentPosition(permBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    // Open permission menu, then open agent menu — permission menu closes.
    fireEvent.click(permBtn)
    expect(await screen.findByRole('dialog', { name: '会话权限' })).toBeVisible()
    expect(screen.queryByText('Plan')).toBeNull()

    fireEvent.click(agentBtn)
    expect(await screen.findByRole('dialog', { name: '切换模式' })).toBeVisible()
    expect(screen.queryByRole('dialog', { name: '会话权限' })).toBeNull()

    fireEvent.click(screen.getByText('Plan'))
    await waitFor(() => expect(transport.setRuntimeMode).toHaveBeenCalledWith('opencode', 'oc-1', { agentPreset: 'plan' }))
    const planBtn = await screen.findByRole('button', { name: 'Plan' })
    expect(planBtn.style.color).toBe('var(--color-gn-orange)')

    fireEvent.click(planBtn)
    fireEvent.click(await screen.findByText('Reviewer'))
    await waitFor(() => expect(transport.setRuntimeMode).toHaveBeenCalledWith('opencode', 'oc-1', { agentPreset: 'reviewer' }))
    expect(await screen.findByRole('button', { name: 'Reviewer' })).toBeVisible()
  })

  it('disables mode switching during a busy turn when duringTurn is absent, and allows it when presets set duringTurn', async () => {
    setupOpenCode({ conn: 'busy' })
    render(<Composer />)
    const scope = workspaceScope(useChatStore.getState())
    act(() => useChatStore.setState({ runtimeModeSnapshot: { scope, permission: 'default', agentPreset: 'build' } }))

    fireEvent.click(await screen.findByRole('button', { name: 'Build' }))
    expect(await screen.findByText('当前回合结束后可切换模式')).toBeVisible()
    expect((await screen.findByText('Plan')).closest('button')).toBeDisabled()

    fireEvent.click(screen.getByRole('button', { name: 'default' }))
    expect((await screen.findByText('Ask')).closest('button')).toBeEnabled()

    // When runtime advertises duringTurn on presets, switching works mid-turn.
    const liveModes = {
      ...ocModes,
      agentPresets: ocModes.agentPresets.map(p => ({ ...p, duringTurn: true })),
    }
    vi.mocked(transport.runtimeModes).mockResolvedValue(liveModes)
    vi.mocked(transport.setRuntimeMode).mockResolvedValue({ ...liveModes, agentPreset: 'plan' })
    act(() => useChatStore.setState({ runtimeModeRevision: 1 }))
    fireEvent.click(screen.getByRole('button', { name: 'Build' }))
    const planBtn = (await screen.findByText('Plan')).closest('button')!
    await waitFor(() => expect(planBtn).toBeEnabled())
    expect(screen.queryByText('当前回合结束后可切换模式')).toBeNull()
    fireEvent.click(planBtn)
    await waitFor(() => expect(transport.setRuntimeMode).toHaveBeenCalledWith('opencode', 'oc-1', { agentPreset: 'plan' }))
  })

  it('passes cwd when previewing draft modes and suppresses duplicate DraftAgentPreset for agentPresetSwitch runtimes', async () => {
    setupOpenCode({ sessionId: undefined, emptyCwd: '/project-x' })
    expect(canChooseAgentPreset(useChatStore.getState())).toBe(false)
    render(<Composer />)
    await waitFor(() => expect(transport.runtimeModes).toHaveBeenCalledWith('opencode', undefined, '/project-x'))
    expect(await screen.findByRole('button', { name: 'Build' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'default' })).toBeVisible()

    // DSH (agentPresets without agentPresetSwitch) still uses DraftAgentPreset semantics in ComposerFooter.
    act(() => {
      useChatStore.setState({
        runtimeChoice: 'dsh',
        runtimes: [{
          id: 'dsh', name: 'DSH', available: true, capabilityVersion: CAPABILITY_VERSION,
          capabilities: { sessionModes: true, permissions: true, agentPresets: true },
        }],
      })
    })
    expect(canChooseAgentPreset(useChatStore.getState())).toBe(true)
  })

  it('renders DSH presets in ComposerFooter left of permissions, lazy-loads, clears Plan when unsupported, and stays visible read-only after session creation', async () => {
    const dshRuntime = {
      id: 'dsh', name: 'DSH', available: true, capabilityVersion: CAPABILITY_VERSION,
      capabilities: { sessionModes: true, permissions: true, agentPresets: true, deferModelPreview: true },
    }
    const dshModes = {
      permission: 'auto',
      agentPreset: 'standard',
      options: [{ value: 'auto', name: 'Auto' }],
      agentPresets: [
        { id: 'standard', supportsPlan: true },
        { id: 'chat', supportsPlan: false },
        { id: 'mine', name: 'My preset', description: 'Custom DSH', supportsPlan: false },
      ],
    }
    useChatStore.setState({
      mode: 'hub', hostId: 'h', runtimeHost: 'h', selectedHostId: 'h',
      runtimes: [dshRuntime], runtimeChoice: 'dsh', sessions: [],
      sessionId: undefined, emptyCwd: '/repo', cwd: undefined, conn: 'ready',
      historyLoading: false, newSessionPending: false, pendingMode: undefined,
      modeWriting: undefined, runtimeModeSnapshot: undefined, runtimeModeRevision: 0,
      modelName: undefined, currentModelId: undefined, models: [],
      refreshGitInfo: vi.fn(), refreshRunningTasks: vi.fn(),
    })
    const scope = workspaceScope(useChatStore.getState())
    act(() => useChatStore.setState({ pendingMode: { scope, patch: { plan: true } } }))
    vi.mocked(transport.runtimeModes).mockReset().mockImplementation(async (_r, sid) => ({
      ...dshModes,
      agentPreset: sid === 'dsh-1' ? 'mine' : 'standard',
    }))

    render(<Composer />)
    const modeBtn = screen.getByRole('button', { name: '选择模式' })
    const permBtn = screen.getByRole('button', { name: '查看权限' })
    expect(modeBtn.compareDocumentPosition(permBtn) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(transport.runtimeModes).not.toHaveBeenCalled()

    fireEvent.click(modeBtn)
    const dialog = await screen.findByRole('dialog', { name: '切换模式' })
    expect(await within(dialog).findByText('标准模式')).toBeVisible()
    expect(within(dialog).getAllByText('选择后会关闭 Plan')).toHaveLength(2)

    fireEvent.click(within(dialog).getByText('My preset'))
    expect(useChatStore.getState().pendingMode).toEqual({
      scope, patch: undefined, agentPreset: dshModes.agentPresets[2],
    })
    expect(screen.getByRole('button', { name: 'My preset' })).toBeVisible()

    // Once session is created, DSH preset button stays visible read-only with active preset.
    act(() => useChatStore.setState({
      sessionId: 'dsh-1',
      sessions: [{ sessionId: 'dsh-1', runtimeId: 'dsh' }],
      runtimeModeSnapshot: { scope: workspaceScope({ ...useChatStore.getState(), sessionId: 'dsh-1' }), agentPreset: 'mine' },
    }))
    const activeBtn = screen.getByRole('button', { name: 'mine' })
    expect(activeBtn).toBeVisible()
    expect(activeBtn.title).toContain('仅新建会话时可切换')
    fireEvent.click(activeBtn)
    const roDialog = await screen.findByRole('dialog', { name: '切换模式' })
    expect(await within(roDialog).findByText('仅新建会话时可切换')).toBeVisible()
    expect(await within(roDialog).findByText('My preset')).toBeVisible()
    expect(within(roDialog).getByText('生效中')).toBeVisible()
    expect(screen.getByRole('button', { name: 'My preset' })).toBeVisible()
    const presetItem = within(roDialog).getByText('标准模式').closest('button')!
    expect(presetItem).toBeDisabled()
    fireEvent.click(presetItem)
    expect(transport.setRuntimeMode).not.toHaveBeenCalled()
  })

  it('clears DSH error on reopen, deduplicates in-flight reads, and keeps existing rows during refresh', async () => {
    const dshRuntime = {
      id: 'dsh', name: 'DSH', available: true, capabilityVersion: CAPABILITY_VERSION,
      capabilities: { sessionModes: true, permissions: true, agentPresets: true, deferModelPreview: true },
    }
    const modes = {
      permission: 'auto', options: [{ value: 'auto', name: 'Auto' }],
      agentPresets: [{ id: 'mine', name: 'My preset', supportsPlan: false }],
    }
    useChatStore.setState({
      mode: 'hub', hostId: 'h', runtimeHost: 'h', selectedHostId: 'h',
      runtimes: [dshRuntime], runtimeChoice: 'dsh', sessions: [],
      sessionId: undefined, emptyCwd: '/repo', cwd: undefined, conn: 'ready',
      historyLoading: false, newSessionPending: false, pendingMode: undefined,
      modeWriting: undefined, runtimeModeSnapshot: undefined, runtimeModeRevision: 0,
      modelName: undefined, currentModelId: undefined, models: [],
      refreshGitInfo: vi.fn(), refreshRunningTasks: vi.fn(),
    })
    let finish!: (value: typeof modes) => void
    const pending = new Promise<typeof modes>(resolve => { finish = resolve })
    const read = vi.mocked(transport.runtimeModes).mockReset()
      .mockRejectedValueOnce(new DOMException('signal timed out', 'TimeoutError'))
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce({ ...modes, agentPresets: [{ id: 'new', name: 'Updated', supportsPlan: true }] })

    render(<Composer />)
    const toggle = screen.getByRole('button', { name: '选择模式' })
    fireEvent.click(toggle)
    expect(await screen.findByRole('alert')).toHaveTextContent('超时')
    fireEvent.click(toggle)
    fireEvent.click(toggle)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('status')).toHaveTextContent('读取模式…')
    fireEvent.click(toggle)
    fireEvent.click(toggle)
    expect(read).toHaveBeenCalledTimes(2)
    await act(async () => finish(modes))
    fireEvent.click(toggle)
    fireEvent.click(toggle)
    expect(screen.getByText('My preset')).toBeVisible()
    expect(await screen.findByText('Updated')).toBeVisible()
  })
})
