import { beforeEach, expect, it, vi } from 'vitest'
import { transport } from '../../api/client'
import { matchSlash, filterSlashArgs } from '../../commands/registry'
import { usePins } from '../historyPins'
import { agentDefaults, setAgentDefaults } from '../agentDefaults'
import { modelKey, rememberedModel, reuseLastSelectionKey, type ModelChoice } from '../prefsEntries'
import { useChatStore } from '../chat'
import { applyUsage } from './metrics'
import { applyCatalog, canUseImages, imageInputSupport, modelAccess, readModels } from './modelCatalog'
import { chooseRuntime, sessionCapability } from './runtimes'
import { handleExtMiscEvent } from './events/extMisc'
import { workspaceScope } from './workspace'

vi.mock('../../api/client', () => ({ transport: {
  reportViewingSession: vi.fn(), getPrefs: vi.fn(), prefsOrigin: vi.fn(() => 'https://hub.test'), putPrefs: async (prefs: unknown) => ({ prefs }),
  onEvent: vi.fn(), runtimeModels: vi.fn(), setModel: vi.fn(), providers: { grok: { setDefaultModel: vi.fn() } }, newSession: vi.fn(), prompt: vi.fn(),
} }))
const get = useChatStore.getState
const set = useChatStore.setState
const caps = { modelCatalog: true, modelSwitch: true, modelPreview: true, reasoningEffort: true, modelPreference: true, images: true }
const driver = { id: 'third', name: 'Peer', available: true, capabilities: caps }
const data = { currentModelId: 'p/a', reasoningEffort: 'high', availableModels: [
  { modelId: 'p/a', name: 'Shared', reasoningEfforts: ['high', 'low'], supportsImages: false, contextWindow: 100 },
  { modelId: 'q/a', name: 'Shared', supportsReasoning: false, reasoningEfforts: ['low'], contextWindow: 200 },
  { modelId: 'removed', name: 'Gone', available: false },
] }
const plain = { ...data, currentModelId: 'q/a' }
const sid = 'opaque/session'

function legacyModel(runtimeId: string, choice: ModelChoice) {
  usePins.getState().absorb({ entries: {
    [modelKey(runtimeId)]: { v: JSON.stringify(choice), at: 1, site: 'legacy' },
  } })
}

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  usePins.setState({ entries: {} })
  set({ mode: 'hub', hostId: 'one', runtimeHost: 'one', selectedHostId: 'one', runtimeChoice: 'third', runtimes: [driver],
    conn: 'ready', sessionId: sid, cwd: '/project', sessions: [{ sessionId: sid, cwd: '/project', runtimeId: 'third' }],
    entries: [], pendingModel: undefined, modelCatalogScope: undefined, workspaceEpoch: 1,
    historyLoading: false, compaction: undefined, guestIdentity: undefined, newSessionPending: false,
    turnStartedAt: undefined, openThoughtId: undefined, refreshSessionStats: vi.fn(), refreshSessions: vi.fn(), refreshGitInfo: vi.fn(),
  })
  applyCatalog(get(), set, data)
  vi.mocked(transport.runtimeModels).mockResolvedValue(data)
})

it('negotiates preview, session read, switch and Compact independently', async () => {
  set({ runtimeHost: undefined })
  expect(matchSlash('/model')).toBeNull()
  set({ runtimeHost: 'two' })
  expect(modelAccess(get()).read).toBe(false)
  set({ runtimeHost: 'one', runtimes: [{ ...driver, capabilities: { ...caps, modelSwitch: false } }] })
  expect(matchSlash('/model')).toBeTruthy()
  expect(matchSlash('/effort')).toBeNull()
  await get().setModel('q/a')
  set({ sessionId: undefined, runtimes: [{ ...driver, capabilities: { modelPreview: true } }] })
  expect(modelAccess(get())).toMatchObject({ read: true, write: false })
  set({ runtimes: [{ ...driver, capabilities: { ...caps, modelPreview: false } }] })
  await readModels(get, set)
  expect(transport.runtimeModels).not.toHaveBeenCalled()
  set({ runtimeChoice: 'grok', runtimes: [{ ...driver, id: 'grok', capabilities: {} }] })
  expect(sessionCapability(get(), 'compact')).toBe(false)
  expect(modelAccess(get()).read).toBe(false)
  expect(transport.setModel).not.toHaveBeenCalled()
})

it('disambiguates names and rejects unknown, unavailable and unadvertised levels', async () => {
  expect(filterSlashArgs('/model ').map((x) => x.arg.insertText)).toEqual(['p/a ', 'q/a'])
  for (const value of ['Shared', 'unknown', 'removed', 'q/a low', 'p/a max']) await matchSlash('/model')!.cmd.run(value)
  expect(transport.setModel).not.toHaveBeenCalled()
  expect(canUseImages(get())).toBe(false)
  vi.mocked(transport.setModel).mockResolvedValue({ models: plain })
  await matchSlash('/model')!.cmd.run('q/a')
  expect(get()).toMatchObject({ currentModelId: 'q/a', modelName: 'Shared · q/a', usage: { size: 200 } })
  expect(get().reasoningEffort).toBeUndefined()
  expect(canUseImages(get())).toBe(true)
  expect(matchSlash('/effort')).toBeNull()
  expect(filterSlashArgs('/effort ')).toEqual([])
})

it('resolves restored effort aliases to the exact wire value for slash commands and first sends', async () => {
  const catalog = {
    ...data, reasoningEffort: 'X_HIGH', availableModels: [{
      modelId: 'p/a', name: 'Example', reasoningEfforts: ['low', 'x-high'], defaultEffort: 'low',
      effortOptions: [{ id: 'deep', value: 'x-high' }],
    }],
  }
  applyCatalog(get(), set, catalog)
  expect(get().reasoningEffort).toBe('x-high')
  vi.mocked(transport.setModel).mockResolvedValue({ models: catalog })
  await matchSlash('/effort')!.cmd.run('DEEP')
  expect(transport.setModel).toHaveBeenCalledWith('p/a', 'x-high', sid)
  set({ sessionId: undefined, cwd: undefined, emptyCwd: '/project' })
  legacyModel('third', { modelId: 'p/a', reasoningEffort: 'X_HIGH' })
  vi.mocked(transport.runtimeModels).mockResolvedValue(catalog)
  vi.mocked(transport.newSession).mockResolvedValue({ sessionId: 'created', runtimeId: 'third', cwd: '/project', models: catalog })
  await get().send('first')
  expect(transport.newSession).toHaveBeenCalledWith(expect.objectContaining({ runtimeModel: 'p/a', runtimeEffort: 'x-high' }))
  expect(transport.prompt).toHaveBeenCalledTimes(1)
})

it('coalesces reads and discards results after leaving and returning to the same runtime', async () => {
  set({ sessionId: undefined, runtimes: [driver, { ...driver, id: 'other' }] })
  let finish!: (v: typeof data) => void
  vi.mocked(transport.runtimeModels).mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
  const old = readModels(get, set)
  const concurrent = readModels(get, set)
  expect(transport.runtimeModels).toHaveBeenCalledTimes(1)
  set(chooseRuntime(get(), 'other'))
  set(chooseRuntime(get(), 'third'))
  await readModels(get, set)
  finish(plain)
  await Promise.all([old, concurrent])
  expect(get().currentModelId).toBe('p/a')
  legacyModel('third', { modelId: 'removed' })
  legacyModel('other', { modelId: 'q/a' })
  applyCatalog(get(), set, { availableModels: [] })
  expect(get().models).toEqual([])
  expect(get().currentModelId).toBeUndefined()
  expect(rememberedModel(usePins.getState().entries, 'third')?.modelId).toBe('removed')
  expect(rememberedModel(usePins.getState().entries, 'other')?.modelId).toBe('q/a')
})

it('纯本机模式不会应用之前 Hub 的模型和权限', async () => {
  setAgentDefaults('one', 'third', { modelId: 'q/a', permission: 'full' })
  vi.mocked(transport.prefsOrigin).mockReturnValue('')
  set({ mode: 'local', sessionId: undefined, emptyCwd: '/work' })
  applyCatalog(get(), set, data)
  expect(get().currentModelId).toBe('p/a')
  vi.mocked(transport.newSession).mockResolvedValueOnce({ sessionId: 'created', runtimeId: 'third' })
  await get().newSession('/work')
  expect(transport.newSession).toHaveBeenCalledWith({ cwd: '/work', runtimeId: 'third' })
})

it('applies the Hub default before model memory and behind draft choices', async () => {
  setAgentDefaults('one', 'third', { modelId: 'q/a' })
  try {
    legacyModel('third', { modelId: 'p/a' })
    applyCatalog(get(), set, data)
    expect(get().currentModelId).toBe('p/a')
    set({ sessionId: undefined, emptyCwd: '/work' })
    applyCatalog(get(), set, data)
    expect(get().currentModelId).toBe('q/a')
    vi.mocked(transport.newSession).mockResolvedValueOnce({ sessionId: 'created', runtimeId: 'third', models: plain })
    await get().newSession('/work')
    expect(vi.mocked(transport.newSession).mock.calls[0][0]?.runtimeModel).toBe('q/a')
    set({ sessionId: undefined, pendingModel: { modelId: 'p/a' } })
    vi.mocked(transport.newSession).mockResolvedValueOnce({ sessionId: 'second', runtimeId: 'third', models: data })
    await get().newSession('/work')
    expect(vi.mocked(transport.newSession).mock.calls[1][0]?.runtimeModel).toBe('p/a')
    expect(agentDefaults('one', 'third')?.modelId).toBe('p/a')
    set({ sessionId: undefined, pendingModel: undefined })
    applyCatalog(get(), set, plain)
    expect(get().currentModelId).toBe('p/a')
  } finally {
    setAgentDefaults('one', 'third', { modelId: undefined })
  }
})

it('默认模型和强度成对回显与创建，手动选择的模型不会继承默认强度', async () => {
  setAgentDefaults('one', 'third', { modelId: 'p/a', reasoningEffort: 'low' })
  set({ sessionId: undefined, emptyCwd: '/work' })
  applyCatalog(get(), set, data)
  expect(get()).toMatchObject({ currentModelId: 'p/a', reasoningEffort: 'low' })
  vi.mocked(transport.newSession).mockResolvedValueOnce({ sessionId: 'created', runtimeId: 'third', models: { ...data, reasoningEffort: 'low' } })
  await get().send('first')
  expect(transport.newSession).toHaveBeenCalledWith({
    cwd: '/work', runtimeId: 'third', runtimeModel: 'p/a', runtimeEffort: 'low', idempotencyKey: expect.stringMatching(/:session$/),
  })
  expect(transport.prompt).toHaveBeenCalledOnce()
  set({ sessionId: undefined, pendingModel: { modelId: 'q/a' } })
  vi.mocked(transport.newSession).mockResolvedValueOnce({ sessionId: 'second', runtimeId: 'third', models: plain })
  await get().newSession('/work')
  expect(transport.newSession).toHaveBeenLastCalledWith({ cwd: '/work', runtimeId: 'third', runtimeModel: 'q/a' })
})

it('关闭沿用后忽略旧版模型记忆，手动切换也不会写入 Hub', async () => {
  legacyModel('third', { modelId: 'q/a' })
  usePins.getState().absorb({ entries: { [reuseLastSelectionKey]: { v: 'false', at: 2, site: 'other' } } })
  vi.mocked(transport.setModel).mockResolvedValue({ models: plain })
  await get().setModel('q/a')
  expect(get().currentModelId).toBe('q/a')
  expect(Object.keys(usePins.getState().entries)).toHaveLength(2)
  set({ sessionId: undefined })
  applyCatalog(get(), set, data)
  expect(get().currentModelId).toBe('p/a')
})

it('默认档位不可用时不单独下发支持档位的模型', async () => {
  setAgentDefaults('one', 'third', { modelId: 'p/a', reasoningEffort: 'retired' })
  set({ sessionId: undefined, emptyCwd: '/work' })
  vi.mocked(transport.newSession).mockResolvedValueOnce({ sessionId: 'new', runtimeId: 'third' })
  await get().newSession('/work')
  expect(transport.newSession).toHaveBeenCalledWith({ cwd: '/work', runtimeId: 'third' })
})

it('右键新建等待启动时的 Hub 同步，按所选 Agent 取模型', async () => {
  const entries = {
    'model:third': { v: JSON.stringify({ modelId: 'q/a' }), site: 'another', at: 1 },
    'model:other': { v: JSON.stringify({ modelId: 'p/a' }), site: 'another', at: 2 },
  }
  vi.mocked(transport.getPrefs).mockResolvedValue({ prefs: { entries }, version: 1 })
  vi.mocked(transport.newSession).mockResolvedValue({ sessionId: 'new', runtimeId: 'third', models: plain })
  await Promise.all([usePins.getState().syncPrefsFromHub(), get().newSession('/work')])
  expect(transport.newSession).toHaveBeenCalledWith({ cwd: '/work', runtimeId: 'third', runtimeModel: 'q/a' })
  expect(get().currentModelId).toBe('q/a')
})

it('新建会话按目标 Agent 复用 Hub 的模型，忽略本机不支持的档位，不覆盖其他端的选择', async () => {
  const saved = { modelId: 'q/a', reasoningEffort: 'retired', contextWindow: 8192 }
  legacyModel('third', saved)
  set({ sessionId: undefined })
  applyCatalog(get(), set, data)
  expect(get().currentModelId).toBe('q/a')
  expect(get().pendingModel).toBeUndefined()
  vi.mocked(transport.newSession).mockResolvedValue({ sessionId: 'created', runtimeId: 'third', models: plain })
  await get().newSession('/work')
  expect(transport.newSession).toHaveBeenCalledWith({ cwd: '/work', runtimeId: 'third', runtimeModel: 'q/a' })
  expect(rememberedModel(usePins.getState().entries, 'third')).toEqual(saved)
})

it.each(['已下线', '目录读取失败'])('右键新建时模型%s会继续使用 Agent 默认模型', async reason => {
  if (reason === '目录读取失败') vi.mocked(transport.runtimeModels).mockRejectedValueOnce(new Error('preview offline'))
  legacyModel('third', { modelId: 'removed' })
  vi.mocked(transport.newSession).mockResolvedValue({ sessionId: 'created', runtimeId: 'third', models: data })
  await get().newSession('/work')
  expect(transport.newSession).toHaveBeenCalledWith({ cwd: '/work', runtimeId: 'third' })
  expect(get().currentModelId).toBe('p/a')
})

it('blocks foreign, guest, compacting and busy selections and stale replies across reconnect', async () => {
  const initial = get()
  for (const patch of [{ conn: 'busy' as const }, { compaction: { sessionId: sid } }, { guestIdentity: {} as never },
    { sessions: [{ sessionId: sid, runtimeId: 'another' }] }, { historyLoading: true }, { selectedHostId: 'two' }]) {
    set({ ...initial, ...patch })
    await get().setModel('q/a')
  }
  expect(transport.setModel).not.toHaveBeenCalled()
  set(initial)
  vi.mocked(transport.setModel).mockImplementationOnce(async () => {
    set({ workspaceEpoch: 2 })
    return { models: plain }
  })
  await get().setModel('q/a')
  expect(get().currentModelId).toBe('p/a')
  expect(agentDefaults('one', 'third')).toBeUndefined()
  expect(get().entries).toHaveLength(0)
})

it('连续切换强度原地更新最后一条提示，保留中间消息和失败记录', async () => {
  vi.mocked(transport.setModel).mockImplementation(async (modelId, reasoningEffort) => ({
    models: { ...data, currentModelId: modelId, reasoningEffort },
  }))
  await get().setModel('p/a', 'low')
  const firstId = get().entries[0].id
  await get().setModel('p/a', 'high')
  expect(get().entries).toMatchObject([{ id: firstId, text: expect.stringContaining('(high)') }])

  get().appendLocalEntry({ kind: 'user', text: '继续' })
  await get().setModel('p/a', 'low')
  vi.mocked(transport.setModel).mockRejectedValueOnce(new Error('拒绝切换'))
  await get().setModel('p/a', 'high')
  await get().setModel('p/a', 'low')
  expect(get().entries).toMatchObject([
    { id: firstId, text: expect.stringContaining('(high)') },
    { kind: 'user', text: '继续' },
    { text: expect.stringContaining('(low)') },
    { text: expect.stringContaining('拒绝切换') },
    { text: expect.stringContaining('(low)') },
  ])
})

it('serializes rapid choices and reconciles an intervening model event before persisting', async () => {
  let finish!: (v: { models: typeof data }) => void
  vi.mocked(transport.setModel).mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    .mockResolvedValueOnce({ models: data })
  const first = get().setModel('q/a')
  const last = get().setModel('p/a', 'high')
  expect(transport.setModel).toHaveBeenCalledTimes(1)
  finish({ models: plain })
  await Promise.all([first, last])
  expect(transport.setModel).toHaveBeenCalledTimes(2)
  expect(get().entries).toMatchObject([{ kind: 'session_event', text: expect.stringContaining('p/a(high)') }])
  expect(agentDefaults('one', 'third')?.modelId).toBe('p/a')
  vi.mocked(transport.setModel).mockImplementationOnce(async () => {
    handleExtMiscEvent(set, get, { type: 'models_update', sessionId: sid, params: data })
    return { models: plain }
  })
  await get().setModel('q/a')
  expect(get().currentModelId).toBe('p/a')
  expect(agentDefaults('one', 'third')?.modelId).toBe('p/a')
})

it('stops before the first prompt on partial success, retains actual state and records one warning', async () => {
  set({ sessionId: undefined, cwd: undefined, emptyCwd: '/project' })
  await readModels(get, set)
  await get().setModel('p/a', 'low')
  vi.mocked(transport.newSession).mockResolvedValue({ sessionId: 'created', runtimeId: 'third', cwd: '/project', models: data, warning: 'low refused' })
  await get().send('hello')
  expect(transport.newSession).toHaveBeenCalledWith(expect.objectContaining({ runtimeModel: 'p/a', runtimeEffort: 'low', runtimeId: 'third' }))
  expect(transport.prompt).not.toHaveBeenCalled()
  expect(get()).toMatchObject({ sessionId: 'created', currentModelId: 'p/a', reasoningEffort: 'high' })
  expect(get().entries).toMatchObject([{ kind: 'session_event', text: 'low refused' }])
  expect(agentDefaults('one', 'third')).toBeUndefined()
  expect(get().modelCatalogScope).toBe(workspaceScope(get()))
})

it('waits for the live directory before sending and stores only confirmed preferences', async () => {
  set({ sessionId: undefined, cwd: undefined, emptyCwd: '/project' })
  await readModels(get, set)
  await get().setModel('p/a', 'low')
  expect(agentDefaults('one', 'third')).toBeUndefined()
  vi.mocked(transport.newSession).mockResolvedValue({ sessionId: 'created', runtimeId: 'third', cwd: '/project' })
  vi.mocked(transport.runtimeModels).mockImplementation(async (_runtime, sessionId) => {
    expect(transport.prompt).not.toHaveBeenCalled()
    return sessionId ? { ...data, reasoningEffort: 'low' } : data
  })
  await get().send('first')
  expect(transport.runtimeModels).toHaveBeenLastCalledWith('third', 'created')
  expect(transport.prompt).toHaveBeenCalledWith([{ type: 'text', text: 'first' }], expect.objectContaining({ sessionId: 'created' }))
  expect(agentDefaults('one', 'third')).toMatchObject({ modelId: 'p/a', reasoningEffort: 'low' })
  expect(transport.providers.grok.setDefaultModel).not.toHaveBeenCalled()
})

it('reconciles a lost write reply once without resending or persisting it', async () => {
  vi.mocked(transport.setModel).mockRejectedValueOnce(new TypeError('timeout'))
  vi.mocked(transport.runtimeModels).mockResolvedValueOnce(plain)
  await get().setModel('q/a')
  expect(transport.setModel).toHaveBeenCalledTimes(1)
  expect(transport.runtimeModels).toHaveBeenCalledTimes(1)
  expect(get().currentModelId).toBe('q/a')
  expect(get().entries).toHaveLength(1)
  expect(agentDefaults('one', 'third')).toBeUndefined()
})

it('暂存休眠会话的模型，在发送时核实实际选择', async () => {
  applyCatalog(get(), set, { ...data, deferred: true })
  await get().setModel('q/a')
  expect(transport.setModel).not.toHaveBeenCalled()
  expect(get().pendingModel?.modelId).toBe('q/a')
  vi.mocked(transport.setModel).mockResolvedValueOnce({ models: data })
  await get().send('first')
  expect(transport.prompt).not.toHaveBeenCalled()
  expect(get().pendingModel?.modelId).toBe('q/a')
  vi.mocked(transport.setModel).mockResolvedValueOnce({ models: plain })
  await get().send('retry')
  expect(transport.prompt).toHaveBeenCalledOnce()
  expect(get().pendingModel).toBeUndefined()
})

it('preserves existing context window when switching to a model without catalog contextWindow and ignores zero size updates', async () => {
  set({
    usage: { used: 12_000, size: 258_000 },
    sessionStatus: { contextTokens: 12_000, contextWindowSize: 258_000, usedPercent: 5 },
  })
  const noWindowCatalog = {
    currentModelId: 'deepseek-flash',
    availableModels: [
      { modelId: 'p/a', name: 'GPT-6.3 Astra', contextWindow: 258_000 },
      { modelId: 'deepseek-flash', name: 'DeepSeek-Flash' },
    ],
  }
  // Model switch response without contextWindow must keep the known window.
  applyCatalog(get(), set, noWindowCatalog)
  expect(get().currentModelId).toBe('deepseek-flash')
  expect(get().usage).toEqual({ used: 12_000, size: 258_000 })

  // Host usage event with size: 0 (emitted by applyModelLocked when catalog omits window) must not zero out usage.size.
  set(applyUsage(get(), { type: 'usage', sessionId: sid, used: 12_000, size: 0 }))
  expect(get().usage).toEqual({ used: 12_000, size: 258_000 })

  // Switching to a model with an explicit positive window updates usage.size and clears stale usedPercent.
  applyCatalog(get(), set, {
    currentModelId: 'p/a',
    availableModels: [
      { modelId: 'p/a', name: 'GPT-6.3 Astra', contextWindow: 128_000 },
      { modelId: 'deepseek-flash', name: 'DeepSeek-Flash' },
    ],
  })
  expect(get().usage).toEqual({ used: 12_000, size: 128_000 })
  expect(get().sessionStatus).toMatchObject({ contextWindowSize: 128_000, usedPercent: undefined })

  // When usage.size was unknown, a zero-size usage event falls back to the active model's catalog contextWindow.
  set({ usage: { used: 500 } })
  set(applyUsage(get(), { type: 'usage', sessionId: sid, used: 600, size: 0 }))
  expect(get().usage).toEqual({ used: 600, size: 128_000 })
})

it.each(['agy', 'dsh'])('allows preview-negotiated images in draft and enforces live handshake after session for %s', runtimeId => {
  const handshakeCaps = { images: true, imageHandshake: true, modelPreview: true, modelCatalog: true }
  const runtime = { id: runtimeId, name: runtimeId, available: true, capabilities: handshakeCaps }

  // Draft state (!sessionId): the preview catalog governs the picker and the host re-checks on send.
  set({
    sessionId: undefined,
    cwd: undefined,
    emptyCwd: '/project',
    runtimeChoice: runtimeId,
    runtimes: [runtime],
  })
  applyCatalog(get(), set, {
    currentModelId: 'vision',
    supportsImages: true,
    availableModels: [{ modelId: 'vision', name: 'Vision', supportsImages: true }],
  })
  expect(imageInputSupport(get())).toBe(true)
  expect(canUseImages(get())).toBe(true)

  // The previewed model row can still explicitly disable images.
  applyCatalog(get(), set, {
    currentModelId: 'text-only',
    supportsImages: true,
    availableModels: [{ modelId: 'text-only', name: 'Text', supportsImages: false }],
  })
  expect(canUseImages(get())).toBe(false)

  // Draft state without model preview cannot admit images.
  set({ runtimes: [{ ...runtime, capabilities: { ...handshakeCaps, modelPreview: false } }] })
  applyCatalog(get(), set, {
    currentModelId: 'vision',
    supportsImages: true,
    availableModels: [{ modelId: 'vision', name: 'Vision', supportsImages: true }],
  })
  expect(imageInputSupport(get())).toBe(false)

  // Established session: undefined before live catalog load, then true once negotiated supportsImages is true.
  set({
    runtimes: [runtime],
    sessionId: 'established-1',
    cwd: '/project',
    sessions: [{ sessionId: 'established-1', cwd: '/project', runtimeId }],
    modelCatalogScope: undefined,
    modelImages: undefined,
  })
  expect(imageInputSupport(get())).toBeUndefined()
  expect(canUseImages(get())).toBe(false)

  applyCatalog(get(), set, {
    currentModelId: 'vision',
    supportsImages: true,
    availableModels: [
      { modelId: 'vision', name: 'Vision', supportsImages: true },
      { modelId: 'text-only', name: 'Text', supportsImages: false },
    ],
  })
  expect(imageInputSupport(get())).toBe(true)
  expect(canUseImages(get())).toBe(true)

  // Current model row can still explicitly disable images after handshake.
  set({ currentModelId: 'text-only' })
  expect(canUseImages(get())).toBe(false)
})
