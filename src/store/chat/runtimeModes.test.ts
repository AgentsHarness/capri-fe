import { beforeEach, expect, it, vi } from 'vitest'
import { transport } from '../../api/client'
import { useChatStore } from '../chat'
import { agentDefaults, setAgentDefaults } from '../agentDefaults'
import { usePins } from '../historyPins'
import { agentDefaultKey } from '../prefsEntries'
import { handleExtMiscEvent } from './events/extMisc'
import { chooseRuntime } from './runtimes'
import { approvedPlanExit, changeRuntimeMode, modeAccess, restoreRuntimeMode, selectAgentPreset } from './runtimeModes'
import { modesFor } from './modePersist'
import { workspaceScope } from './workspace'
import { canUseImages } from './modelCatalog'

vi.mock('../../api/client', () => ({ transport: {
  prefsOrigin: () => 'https://hub.test', putPrefs: async (prefs: unknown) => ({ prefs }), getPrefs: vi.fn(), reportViewingSession: vi.fn(),
  onEvent: vi.fn(), runtimeModes: vi.fn(), setRuntimeMode: vi.fn(), newSession: vi.fn(), prompt: vi.fn(), sessionState: vi.fn(),
  providers: { grok: { permissionsReset: vi.fn() } },
} }))
const get = useChatStore.getState
const set = useChatStore.setState
const modes = { permission: 'read-only', options: [{ value: 'read-only', name: 'Read Only' }] }
const caps = { sessionModes: true, images: true, imageHandshake: true, modelPreview: true }
const runtimes = ['a', 'b'].map(id => ({ id, name: id, available: true, capabilities: caps }))

beforeEach(() => {
  vi.resetAllMocks()
  usePins.setState({ entries: {} })
  set({
    mode: 'hub', hostId: 'test', runtimeHost: 'test', selectedHostId: 'test', runtimes, runtimeChoice: 'a',
    conn: 'ready', sessionId: undefined, emptyCwd: '/project', sessions: [{ sessionId: 's', runtimeId: 'a' }],
    guestIdentity: undefined, pendingMode: undefined, modeWriting: undefined, workspaceEpoch: 2,
    newSessionPending: false, historyLoading: false, compaction: undefined, turnStartedAt: undefined,
    permissionMode: 'normal', planMode: false, refreshSessions: vi.fn(), refreshSessionStats: vi.fn(), refreshGitInfo: vi.fn(),
  })
})

it('退出 Plan 后迟到的快照不能重新开启 Plan，切换到另一会话仍能恢复它的 Plan', () => {
  const plan = { plan: true, permission: 'auto' }
  set({ sessionId: 's' })
  restoreRuntimeMode(get, set, plan)
  try {
    set(approvedPlanExit(get()))
    restoreRuntimeMode(get, set, plan)
    expect(get().planMode).toBe(false)
    expect(get().runtimeModeSnapshot).toMatchObject({ plan: false, permission: 'auto' })
    set({ sessionId: 'other' })
    restoreRuntimeMode(get, set, plan)
    expect(get().planMode).toBe(true)
    expect(get().runtimeModeSnapshot?.plan).toBe(true)
  } finally {
    modesFor(get).resetPlanExitApprovedForTest()
  }
})

it('新建会话等待 Hub 返回权限，即使 Agent 不支持模型记忆', async () => {
  const entries = { [agentDefaultKey('test', 'a', 'permission')]: { v: 'read-only', at: 1, site: 'other' } }
  vi.mocked(transport.getPrefs).mockResolvedValue({ prefs: { entries }, version: 1 })
  vi.mocked(transport.runtimeModes).mockResolvedValue(modes)
  vi.mocked(transport.newSession).mockResolvedValue({ sessionId: 'new', runtimeId: 'a' })
  await Promise.all([usePins.getState().syncPrefsFromHub(), get().newSession()])
  expect(vi.mocked(transport.newSession).mock.calls[0][0]?.runtimeMode).toEqual({ permission: 'read-only' })
})

it('applies only this device and agent’s permission and keeps a separately selected plan', async () => {
  setAgentDefaults('test', 'a', { permission: 'read-only' })
  setAgentDefaults('test', 'b', { permission: 'auto' })
  setAgentDefaults('other', 'a', { permission: 'full' })
  try {
    vi.mocked(transport.runtimeModes).mockResolvedValue(modes)
    vi.mocked(transport.newSession).mockResolvedValue({ sessionId: 'new', runtimeId: 'a' })
    await changeRuntimeMode(get, set, workspaceScope(get()), { plan: true })
    await get().send('hello')
    expect(vi.mocked(transport.newSession).mock.calls[0][0]?.runtimeMode).toEqual({ permission: 'read-only', plan: true })
  } finally {
    setAgentDefaults('test', 'a', { permission: undefined })
    setAgentDefaults('test', 'b', { permission: undefined })
    setAgentDefaults('other', 'a', { permission: undefined })
  }
})

it('blocks an obsolete permission until a draft overrides it', async () => {
  setAgentDefaults('test', 'a', { permission: 'removed' })
  try {
    vi.mocked(transport.runtimeModes).mockResolvedValue(modes)
    vi.mocked(transport.newSession).mockResolvedValue({ sessionId: 'new', runtimeId: 'a' })
    await get().send('hello')
    expect(transport.newSession).not.toHaveBeenCalled()
    expect(transport.prompt).not.toHaveBeenCalled()
    await changeRuntimeMode(get, set, workspaceScope(get()), { permission: 'read-only' })
    await get().send('retry')
    expect(vi.mocked(transport.newSession).mock.calls[0][0]?.runtimeMode).toEqual({ permission: 'read-only' })
  } finally {
    setAgentDefaults('test', 'a', { permission: undefined })
  }
})

it('seeds Grok normal via standard runtimeMode even when the shared process was in always-approve mode', async () => {
  set({ runtimeChoice: 'grok', permissionMode: 'always-approve', runtimes: [
    { ...runtimes[0], id: 'grok', capabilities: { permissions: true, sessionModes: true, 'grok.mode': true } },
  ] })
  setAgentDefaults('test', 'grok', { permission: 'normal' })
  try {
    vi.mocked(transport.runtimeModes).mockResolvedValue({
      permission: 'always-approve',
      options: [{ value: 'normal', name: 'Normal' }, { value: 'auto', name: '帮我审批' }, { value: 'always-approve', name: 'Always-Approve' }],
    })
    vi.mocked(transport.newSession).mockResolvedValue({ sessionId: 'new', runtimeId: 'grok' })
    await get().newSession()
    const request = vi.mocked(transport.newSession).mock.calls[0][0]
    expect(request?.runtimeMode).toEqual({ permission: 'normal' })
    expect(request?.meta).toBeUndefined()
  } finally {
    setAgentDefaults('test', 'grok', { permission: undefined })
  }
})

it('applies both draft controls on creation before the first prompt, without changing global settings', async () => {
  const scope = workspaceScope(get())
  await changeRuntimeMode(get, set, scope, { permission: 'read-only' })
  await changeRuntimeMode(get, set, scope, { plan: true })
  expect(transport.setRuntimeMode).not.toHaveBeenCalled()
  expect(agentDefaults('test', 'a')).toBeUndefined()
  vi.mocked(transport.newSession).mockResolvedValue({ sessionId: 'new', runtimeId: 'a', cwd: '/project' })
  await get().send('hello')
  expect(transport.newSession).toHaveBeenCalledWith(expect.objectContaining({
    runtimeId: 'a', runtimeMode: { permission: 'read-only', plan: true },
  }))
  expect(transport.prompt).toHaveBeenCalledOnce()
  expect(get()).toMatchObject({ pendingMode: undefined, permissionMode: 'normal', planMode: false })
  expect(agentDefaults('test', 'a')).toEqual({ permission: 'read-only' })
  vi.mocked(transport.runtimeModes).mockResolvedValue(modes)
  await get().newSession('/next')
  expect(vi.mocked(transport.newSession).mock.calls[1][0]?.runtimeMode).toEqual({ permission: 'read-only' })
})

it('已有会话只记住确认的权限选择，切换计划和失败的切换不覆盖它', async () => {
  set({ sessionId: 's' })
  const scope = workspaceScope(get())
  vi.mocked(transport.setRuntimeMode).mockResolvedValueOnce(modes)
    .mockResolvedValueOnce({ ...modes, permission: 'auto', plan: true })
    .mockRejectedValueOnce(new Error('rejected'))
  await changeRuntimeMode(get, set, scope, { permission: 'read-only' })
  await changeRuntimeMode(get, set, scope, { plan: true })
  await expect(changeRuntimeMode(get, set, scope, { permission: 'full' })).rejects.toThrow('rejected')
  expect(agentDefaults('test', 'a')).toEqual({ permission: 'read-only' })
  expect(agentDefaults('test', 'b')).toBeUndefined()
  expect(agentDefaults('other', 'a')).toBeUndefined()
})

it('invalidates draft permissions and negotiated images when switching agents and scopes', async () => {
  const scope = workspaceScope(get())
  await changeRuntimeMode(get, set, scope, { permission: 'full' })
  // Draft images follow the preview catalog; switching agents still discards that catalog.
  set({ modelCatalogScope: scope, modelImages: true })
  expect(canUseImages(get())).toBe(true)
  // On an established session, negotiated images are enabled until switching agents or scopes.
  set({ sessionId: 's', cwd: '/project' })
  const sessionScope = workspaceScope(get())
  set({ modelCatalogScope: sessionScope, modelImages: true })
  expect(canUseImages(get())).toBe(true)
  set({ sessionId: undefined, ...chooseRuntime(get(), 'b') })
  expect(canUseImages(get())).toBe(false)
  expect(get().modelImages).toBeUndefined()
  expect(get().modelCatalogScope).toBeUndefined()
  expect(get().pendingMode).toBeUndefined()
  await changeRuntimeMode(get, set, scope, { permission: 'full' })
  expect(get().pendingMode).toBeUndefined()
  set({ hostId: 'switched' })
  expect(modeAccess(get()).enabled).toBe(false)
})

it('scopes additional directories to a single draft and retains them for a retry', async () => {
  const agy = { id: 'agy', name: 'agy', available: true, capabilities: { additionalDirectories: true } }
  set({ runtimeChoice: 'agy', runtimes: [agy, ...runtimes], draftDirectories: ['/old'] })
  get().setEmptyCwd('/repo')
  expect(get().draftDirectories).toBeUndefined()
  set({ draftDirectories: ['/other'] })
  set(chooseRuntime(get(), 'a'))
  expect(get().draftDirectories).toBeUndefined()
  set(chooseRuntime(get(), 'agy'))
  set({ draftDirectories: ['/docs', '/lib'] })
  vi.mocked(transport.newSession).mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ sessionId: 'next', runtimeId: 'agy', cwd: '/repo' })
  await get().send('first prompt')
  await get().send('retry')
  expect(transport.newSession).toHaveBeenCalledTimes(2)
  for (const [config] of vi.mocked(transport.newSession).mock.calls) {
    expect(config).toMatchObject({ cwd: '/repo', additionalDirectories: ['/docs', '/lib'] })
  }
  expect(get().draftDirectories).toBeUndefined()
})

it('keeps the DSH preset across directory and permission changes and sends it only on creation', async () => {
  const dsh = { id: 'dsh', name: 'DSH', available: true, capabilities: { ...caps, agentPresets: true } }
  set({ runtimeChoice: 'dsh', runtimes: [dsh], emptyCwd: undefined })
  const scope = workspaceScope(get())
  await changeRuntimeMode(get, set, scope, { plan: true, permission: 'auto' })
  set(selectAgentPreset(get(), scope, { id: 'chat', supportsPlan: false }))
  get().setEmptyCwd('/repo')
  expect(get().pendingMode?.patch).toEqual({ permission: 'auto' })
  await changeRuntimeMode(get, set, workspaceScope(get()), { permission: 'read-only' })
  set(selectAgentPreset(get(), scope, { id: 'stale', supportsPlan: true }))
  vi.mocked(transport.newSession).mockResolvedValue({ sessionId: 'fresh', runtimeId: 'dsh', cwd: '/repo' })
  await get().send('first prompt')
  expect(transport.newSession).toHaveBeenCalledWith(expect.objectContaining({
    runtimeId: 'dsh', cwd: '/repo', agentPreset: 'chat', runtimeMode: { permission: 'read-only' },
  }))
  expect(transport.setRuntimeMode).not.toHaveBeenCalled()
  expect(transport.prompt).toHaveBeenCalledOnce()
  expect(get().pendingMode).toBeUndefined()
})

it('retries with the chosen DSH preset after creation fails and omits an empty permission patch', async () => {
  set({ runtimeChoice: 'dsh', runtimes: [{ ...runtimes[0], id: 'dsh', capabilities: { ...caps, agentPresets: true } }] })
  set(selectAgentPreset(get(), workspaceScope(get()), { id: 'mine', supportsPlan: true }))
  vi.mocked(transport.newSession).mockRejectedValueOnce(new Error('preset unavailable'))
    .mockResolvedValueOnce({ sessionId: 'next', runtimeId: 'dsh' })
  await get().send('first prompt')
  expect(transport.prompt).not.toHaveBeenCalled()
  await get().send('second prompt')
  const retry = vi.mocked(transport.newSession).mock.calls[1]?.[0]
  expect(retry?.agentPreset).toBe('mine')
  expect(retry?.runtimeMode).toBeUndefined()
  expect(transport.prompt).toHaveBeenCalledOnce()
})

it.each(['normal', 'auto', 'always-approve'] as const)('stages Grok %s until sending via standard runtimeMode without changing the shared mode', async (permission) => {
  set({ runtimeChoice: 'grok', permissionMode: 'always-approve', runtimes: [
    { ...runtimes[0], id: 'grok', capabilities: { permissions: true, sessionModes: true, 'grok.mode': true } },
  ] })
  await changeRuntimeMode(get, set, workspaceScope(get()), { permission })
  expect(transport.setRuntimeMode).not.toHaveBeenCalled()
  expect(get().permissionMode).toBe('always-approve')
  expect(get().pendingMode?.patch?.permission).toBe(permission)
  get().handleEvent({ type: 'yolo_mode_changed', runtimeId: 'grok', params: { permission_mode: 'ask' } })
  expect(agentDefaults('test', 'grok')).toBeUndefined()
  vi.mocked(transport.newSession).mockResolvedValue({ sessionId: 'new', runtimeId: 'grok', cwd: '/project' })
  await get().send('hello')
  const config = vi.mocked(transport.newSession).mock.calls[0][0]
  expect(config?.runtimeMode).toEqual({ permission })
  expect(config?.meta).toBeUndefined()
  expect(agentDefaults('test', 'grok')).toEqual({ permission })
  expect(transport.prompt).toHaveBeenCalledOnce()
})

it('applies a sleeping session permission only when sending and blocks on rejection', async () => {
  set({ sessionId: 's' })
  const scope = workspaceScope(get())
  await changeRuntimeMode(get, set, scope, { permission: 'read-only' }, modes.options, true)
  expect(transport.setRuntimeMode).not.toHaveBeenCalled()
  vi.mocked(transport.setRuntimeMode).mockRejectedValueOnce(new Error('rejected'))
  await get().send('wait')
  expect(transport.prompt).not.toHaveBeenCalled()
  expect(get().pendingMode?.patch?.permission).toBe('read-only')
  vi.mocked(transport.setRuntimeMode).mockResolvedValueOnce(modes)
  await get().send('retry')
  expect(transport.prompt).toHaveBeenCalledOnce()
  expect(get().pendingMode).toBeUndefined()
})

it('requires explicit live support even for roster-only busy sessions and keeps other write locks', async () => {
  const options = [{ value: 'auto', name: 'Auto', duringTurn: true }]
  set({ sessionId: 's', sessions: [{ sessionId: 's', runtimeId: 'a', status: { state: 'active', busy: true } }] })
  const scope = workspaceScope(get())
  await changeRuntimeMode(get, set, scope, { permission: 'auto' })
  await changeRuntimeMode(get, set, scope, { permission: 'read-only' }, options)
  await changeRuntimeMode(get, set, scope, { permission: 'auto', plan: true }, options)
  set({ compaction: { sessionId: 's' } })
  await changeRuntimeMode(get, set, scope, { permission: 'auto' }, options)
  expect(transport.setRuntimeMode).not.toHaveBeenCalled()
  set({ compaction: undefined })
  await changeRuntimeMode(get, set, scope, { permission: 'auto' }, options)
  expect(transport.setRuntimeMode).toHaveBeenCalledWith('a', 's', { permission: 'auto' })
})

it('restores the current mode on reconnect and rejects a stale state response after a live change', async () => {
  set({ sessionId: 's', sessions: [{ sessionId: 's', runtimeId: 'codex' }], runtimes: [{ ...runtimes[0], id: 'codex' }] })
  restoreRuntimeMode(get, set, { permission: 'workspace-write' })
  expect(get().runtimeModeSnapshot?.permission).toBe('workspace-write')
  expect(transport.sessionState).not.toHaveBeenCalled()
  vi.mocked(transport.sessionState).mockResolvedValue({
    sessionId: 's', runtimeId: 'codex', state: 'idle', busy: false, awaitingInput: false, runtimeMode: { permission: 'read-only' },
  })
  restoreRuntimeMode(get, set, undefined)
  await Promise.resolve()
  expect(get().runtimeModeSnapshot?.permission).toBe('read-only')
  restoreRuntimeMode(get, set, undefined)
  handleExtMiscEvent(set, get, { type: 'modes_update', sessionId: 's', modes: { permission: 'workspace-write', plan: true } })
  await Promise.resolve()
  expect(get().runtimeModeSnapshot).toEqual({ scope: workspaceScope(get()), permission: 'workspace-write', plan: true })
  expect(get().planMode).toBe(true)
})

it('ignores a session-state result carrying a different session ID', async () => {
  set({ sessionId: 's', runtimeModeSnapshot: undefined, planMode: false })
  vi.mocked(transport.sessionState).mockResolvedValueOnce({
    sessionId: 'foreign', state: 'idle', busy: false, awaitingInput: false, runtimeMode: { permission: 'auto', plan: true },
  })
  restoreRuntimeMode(get, set, undefined)
  await Promise.resolve()
  expect(transport.sessionState).toHaveBeenCalledWith('s')
  expect(get().runtimeModeSnapshot).toBeUndefined()
  expect(get().planMode).toBe(false)
})

it('supports live agentPresetSwitch on drafts, cold sessions, live sessions, and blocks it during busy turns', async () => {
  const oc = { id: 'opencode', name: 'OpenCode', available: true, capabilities: { ...caps, agentPresets: true, agentPresetSwitch: true } }
  const ocModes = {
    permission: 'default',
    agentPreset: 'reviewer',
    options: [
      { value: 'default', name: 'Default', duringTurn: true },
      { value: 'full-access', name: 'Full Access', duringTurn: true, unrestricted: true },
    ],
    agentPresets: [
      { id: 'build', name: 'Build', supportsPlan: false },
      { id: 'plan', name: 'Plan', supportsPlan: false },
      { id: 'reviewer', name: 'Reviewer', color: '#22c55e', supportsPlan: false },
    ],
  }
  set({ runtimeChoice: 'opencode', runtimes: [oc], emptyCwd: '/repo', sessionId: undefined, pendingMode: undefined })
  const scope = workspaceScope(get())
  vi.mocked(transport.runtimeModes).mockResolvedValue(ocModes)
  vi.mocked(transport.newSession).mockResolvedValue({ sessionId: 'oc1', runtimeId: 'opencode', cwd: '/repo', modes: { permission: 'default', agentPreset: 'reviewer' } })
  await changeRuntimeMode(get, set, scope, { agentPreset: 'reviewer' })
  await get().send('hello')
  expect(transport.newSession).toHaveBeenCalledWith(expect.objectContaining({
    runtimeId: 'opencode', cwd: '/repo', runtimeMode: { agentPreset: 'reviewer' },
  }))
  expect(get().runtimeModeSnapshot).toEqual({ scope: workspaceScope(get()), permission: 'default', agentPreset: 'reviewer' })

  // Live switch updates runtimeModeSnapshot once the turn is idle.
  set({ conn: 'ready', turnStartedAt: undefined })
  const liveScope = workspaceScope(get())
  vi.mocked(transport.setRuntimeMode).mockResolvedValueOnce({ ...ocModes, agentPreset: 'plan' })
  await changeRuntimeMode(get, set, liveScope, { agentPreset: 'plan' }, ocModes.options)
  expect(transport.setRuntimeMode).toHaveBeenCalledWith('opencode', 'oc1', { agentPreset: 'plan' })
  expect(get().runtimeModeSnapshot?.agentPreset).toBe('plan')

  // Busy turn blocks agentPreset switch when presets lack duringTurn,
  // while allowing it when the runtime marks presets with duringTurn: true.
  set({ conn: 'busy' })
  vi.mocked(transport.setRuntimeMode).mockClear()
  await changeRuntimeMode(get, set, liveScope, { agentPreset: 'build' }, ocModes.options, false, ocModes.agentPresets)
  expect(transport.setRuntimeMode).not.toHaveBeenCalled()
  const livePresets = ocModes.agentPresets.map(p => ({ ...p, duringTurn: true }))
  vi.mocked(transport.setRuntimeMode).mockResolvedValueOnce({ ...ocModes, agentPreset: 'build', agentPresets: livePresets })
  await changeRuntimeMode(get, set, liveScope, { agentPreset: 'build' }, ocModes.options, false, livePresets)
  expect(transport.setRuntimeMode).toHaveBeenCalledWith('opencode', 'oc1', { agentPreset: 'build' })
  expect(get().runtimeModeSnapshot?.agentPreset).toBe('build')
  vi.mocked(transport.setRuntimeMode).mockResolvedValueOnce({ ...ocModes, permission: 'full-access', agentPreset: 'build', agentPresets: livePresets })
  await changeRuntimeMode(get, set, liveScope, { permission: 'full-access' }, ocModes.options, false, livePresets)
  expect(transport.setRuntimeMode).toHaveBeenCalledWith('opencode', 'oc1', { permission: 'full-access' })

  // External modes_update event refreshes agentPreset.
  handleExtMiscEvent(set, get, { type: 'modes_update', sessionId: 'oc1', modes: { permission: 'default', agentPreset: 'build' } })
  expect(get().runtimeModeSnapshot).toEqual({ scope: liveScope, permission: 'default', agentPreset: 'build' })
})

it('ignores a late live reply, locks writes and handles only owner announcements', async () => {
  set({ sessionId: 's', runtimeModeRevision: 0 })
  const scope = workspaceScope(get())
  let finish!: (value: typeof modes) => void
  vi.mocked(transport.setRuntimeMode).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const result = changeRuntimeMode(get, set, scope, { permission: 'read-only' })
  expect(modeAccess(get()).write).toBe(false)
  expect(transport.setRuntimeMode).toHaveBeenCalledWith('a', 's', { permission: 'read-only' })
  handleExtMiscEvent(set, get, { type: 'modes_update', sessionId: 'other', modes })
  expect(get().runtimeModeRevision).toBe(0)
  handleExtMiscEvent(set, get, { type: 'modes_update', sessionId: 's', modes })
  expect(get().runtimeModeRevision).toBe(1)
  set({ workspaceEpoch: 3 })
  finish(modes)
  expect(await result).toBeUndefined()
  expect(agentDefaults('test', 'a')).toBeUndefined()
  expect(get().modeWriting).toBeUndefined()
})
