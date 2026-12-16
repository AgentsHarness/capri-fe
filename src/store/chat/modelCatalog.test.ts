import { beforeEach, expect, it, vi } from 'vitest'
import { transport } from '../../api/client'
import { matchSlash, filterSlashArgs } from '../../commands/registry'
import { useChatStore } from '../chat'
import { applyCatalog, canUseImages, modelAccess, readModels } from './modelCatalog'
import { chooseRuntime, runtimeDefault, sessionCapability, setRuntimeDefault } from './runtimes'
import { handleExtMiscEvent } from './events/extMisc'
import { workspaceScope } from './workspace'

vi.mock('../../api/client', () => ({ transport: {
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

beforeEach(() => {
  vi.resetAllMocks()
  localStorage.clear()
  set({ hostId: 'one', runtimeHost: 'one', selectedHostId: 'one', runtimeChoice: 'third', runtimes: [driver],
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
  setRuntimeDefault('one', 'third', { modelId: 'p/a', reasoningEffort: 'X_HIGH' })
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
  setRuntimeDefault('one', 'third', { modelId: 'removed' })
  setRuntimeDefault('two', 'third', { modelId: 'q/a' })
  applyCatalog(get(), set, { availableModels: [] })
  expect(get().models).toEqual([])
  expect(runtimeDefault('one', 'third')).toBeUndefined()
  expect(runtimeDefault('two', 'third')?.modelId).toBe('q/a')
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
  await get().setModel('q/a', undefined, { asDefault: true })
  expect(get().currentModelId).toBe('p/a')
  expect(runtimeDefault('one', 'third')).toBeUndefined()
  expect(get().entries).toHaveLength(0)
})

it('serializes rapid choices and reconciles an intervening model event before persisting', async () => {
  let finish!: (v: { models: typeof data }) => void
  vi.mocked(transport.setModel).mockReturnValueOnce(new Promise((resolve) => { finish = resolve }))
    .mockResolvedValueOnce({ models: data })
  const first = get().setModel('q/a')
  const last = get().setModel('p/a', 'high', { asDefault: true })
  expect(transport.setModel).toHaveBeenCalledTimes(1)
  finish({ models: plain })
  await Promise.all([first, last])
  expect(transport.setModel).toHaveBeenCalledTimes(2)
  expect(get().entries).toHaveLength(2)
  expect(runtimeDefault('one', 'third')?.modelId).toBe('p/a')
  vi.mocked(transport.setModel).mockImplementationOnce(async () => {
    handleExtMiscEvent(set, get, { type: 'models_update', sessionId: sid, params: data })
    return { models: plain }
  })
  await get().setModel('q/a', undefined, { asDefault: true })
  expect(get().currentModelId).toBe('p/a')
  expect(runtimeDefault('one', 'third')?.modelId).toBe('p/a')
})

it('stops before the first prompt on partial success, retains actual state and records one warning', async () => {
  set({ sessionId: undefined, cwd: undefined, emptyCwd: '/project' })
  await readModels(get, set)
  await get().setModel('p/a', 'low', { asDefault: true })
  vi.mocked(transport.newSession).mockResolvedValue({ sessionId: 'created', runtimeId: 'third', cwd: '/project', models: data, warning: 'low refused' })
  await get().send('hello')
  expect(transport.newSession).toHaveBeenCalledWith(expect.objectContaining({ runtimeModel: 'p/a', runtimeEffort: 'low', runtimeId: 'third' }))
  expect(transport.prompt).not.toHaveBeenCalled()
  expect(get()).toMatchObject({ sessionId: 'created', currentModelId: 'p/a', reasoningEffort: 'high' })
  expect(get().entries).toMatchObject([{ kind: 'session_event', text: 'low refused' }])
  expect(runtimeDefault('one', 'third')).toBeUndefined()
  expect(get().modelCatalogScope).toBe(workspaceScope(get()))
})

it('waits for the live directory before sending and stores only confirmed preferences', async () => {
  set({ sessionId: undefined, cwd: undefined, emptyCwd: '/project' })
  await readModels(get, set)
  await get().setModel('p/a', 'low', { asDefault: true })
  expect(runtimeDefault('one', 'third')).toBeUndefined()
  vi.mocked(transport.newSession).mockResolvedValue({ sessionId: 'created', runtimeId: 'third', cwd: '/project' })
  vi.mocked(transport.runtimeModels).mockImplementation(async (_runtime, sessionId) => {
    expect(transport.prompt).not.toHaveBeenCalled()
    return sessionId ? { ...data, reasoningEffort: 'low' } : data
  })
  await get().send('first')
  expect(transport.runtimeModels).toHaveBeenLastCalledWith('third', 'created')
  expect(transport.prompt).toHaveBeenCalledWith([{ type: 'text', text: 'first' }], expect.objectContaining({ sessionId: 'created' }))
  expect(runtimeDefault('one', 'third')).toMatchObject({ modelId: 'p/a', reasoningEffort: 'low' })
  expect(transport.providers.grok.setDefaultModel).not.toHaveBeenCalled()
})

it('reconciles a lost write reply once without resending or persisting it', async () => {
  vi.mocked(transport.setModel).mockRejectedValueOnce(new TypeError('timeout'))
  vi.mocked(transport.runtimeModels).mockResolvedValueOnce(plain)
  await get().setModel('q/a', undefined, { asDefault: true })
  expect(transport.setModel).toHaveBeenCalledTimes(1)
  expect(transport.runtimeModels).toHaveBeenCalledTimes(1)
  expect(get().currentModelId).toBe('q/a')
  expect(get().entries).toHaveLength(1)
  expect(runtimeDefault('one', 'third')).toBeUndefined()
})
