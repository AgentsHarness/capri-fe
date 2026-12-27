import { connectedRuntime, runtimeInfo } from '../../test/runtime'
import { beforeEach, expect, it, vi } from 'vitest'
import { filterSlashCommands, matchSlash } from '../../commands/registry'
import { transport } from '../../api/client'
import { useChatStore } from './store'
import { catalogKey } from './commandCatalog'
import { currentExtension, currentFeature, extension, feature, sessionExtension } from './extensions'
import { canUseImages } from './modelCatalog'
import { workspaceScope } from './workspace'
import { chooseRuntime, sessionCapability } from './runtimes'

vi.mock('../../api/client', () => ({ transport: {
  onEvent: vi.fn(),
  providers: {
    grok: { settings: vi.fn(async () => ({})), memoryList: vi.fn() },
    catalog: { mcpList: vi.fn() },
  },
  goalSet: vi.fn(), goalStatus: vi.fn(), prompt: vi.fn(),
} }))

const { getState: get, setState: set } = useChatStore
function session(id: string, caps: Record<string, boolean>) {
  set({ ...connectedRuntime(id, caps), selectedHostId: 'h',
    sessions: [{ sessionId: 'opaque', runtimeId: id, cwd: '/a' }], sessionId: 'opaque', cwd: '/a',
    conn: 'ready', guestIdentity: undefined, historyLoading: false,
    newSessionPending: false, models: [], workspaceEpoch: (get().workspaceEpoch ?? 0) + 1 })
}

beforeEach(() => { vi.clearAllMocks() })

it('requires an active session for the session catalog but permits runtime-scoped catalogs', () => {
  session('codex', { 'catalog.mcp': true })
  const catalog = currentFeature(get, 'mcp')
  expect(catalog()).toBeDefined()
  set({ historyLoading: true })
  expect(catalog()).toBeUndefined()
  set({ historyLoading: false, newSessionPending: true })
  expect(catalog()).toBeUndefined()
  set({ newSessionPending: false, sessionId: undefined })
  expect(feature(get(), 'mcp')).toBeUndefined()
  session('grok', {
    catalogRuntimeScoped: true, 'catalog.mcp': true, 'catalog.mcp.manage': true,
    'catalog.plugins': true, 'catalog.plugins.manage': true, 'catalog.plugins.toggle': true,
    'catalog.agents': true, 'catalog.agents.manage': true,
  })
  set({ sessionId: undefined })
  expect(feature(get(), 'mcp')).toBeDefined()
  expect(feature(get(), 'manageMcp')).toBeUndefined()
  expect(feature(get(), 'plugins')).toBeDefined()
  expect(feature(get(), 'managePlugins')).toBeUndefined()
  expect(feature(get(), 'manageAgents')).toBeDefined()
})

it('only allows note previews with both file access and an active memory grant', () => {
  session('grok', { 'grok.fs': true })
  expect(feature(get(), 'memoryPreview')).toBeUndefined()
  session('grok', { 'grok.memory': true, 'grok.memory.manage': true })
  expect(feature(get(), 'manageMemory')).toBeDefined()
  expect(feature(get(), 'memoryPreview')).toBeUndefined()
  const caps = { 'grok.memory': true, 'grok.fs': true }
  session('grok', caps)
  const preview = currentFeature(get, 'memoryPreview')
  expect(preview()).toBeDefined()
  expect(feature(get(), 'manageMemory')).toBeUndefined()
  session('other', caps)
  expect(feature(get(), 'memoryPreview')).toBeUndefined()
  session('grok', caps)
  expect(preview()).toBeUndefined()
  expect(feature(get(), 'memoryPreview')).toBeDefined()
})

it('gates every private read, management path and fallback on a matching handshake', async () => {
  const caps = { 'grok.memory': true, 'host.goal': true, 'catalog.mcp': true, 'catalog.mcp.manage': true, 'catalog.mcp.toggleTool': true }
  session('grok', caps)
  expect(matchSlash('/memory')).toBeTruthy()
  expect(matchSlash('/dream')).toBeNull()
  expect(extension(get(), 'catalog.mcp.toggleTool')).toBe(true)
  expect(extension(get(), 'catalog.plugins.toggle')).toBe(false)
  await get().goalSet('blocked')
  session('grok', { 'grok.memory': true, 'host.goal': true, 'catalog.mcp': true })
  await expect(get().mcpToggle('one', true)).rejects.toThrow()
  expect(transport.goalSet).not.toHaveBeenCalled()
  for (const patch of [{ runtimeHost: undefined }, { selectedHostId: 'other' }, { guestIdentity: {} as never }, { conn: 'offline' as const }]) {
    session('grok', caps)
    set(patch)
    expect(sessionExtension(get(), 'grok.memory')).toBe(false)
    expect(matchSlash('/goal')).toBeNull()
    await get().goalStatus()
    await expect(get().mcpList()).rejects.toThrow()
    await get().refreshMemory()
  }
  expect(transport.providers.grok.settings).not.toHaveBeenCalled()
  expect(transport.providers.grok.memoryList).not.toHaveBeenCalled()
  expect(transport.goalStatus).not.toHaveBeenCalled()
})

it('keeps private command diagnostics out of a sessionless runtime without those grants', async () => {
  session('other', { 'grok.btw': true, 'grok.memory': true, 'grok.memory.manage': true })
  set({ sessionId: undefined, entries: [] })
  await get().askBtw('question')
  await get().memoryFlush()
  await get().rememberNote('private')
  expect(get().entries).toEqual([])
})

it('standard commands and exact matches are independent of the driver name', () => {
  const menus = ['alpha', 'beta'].map(id => {
    session(id, { compact: true, commands: true, modelCatalog: true, 'future.eval': true })
    expect(matchSlash('/compact')).toBeTruthy()
    expect(matchSlash('/model')).toBeTruthy()
    expect(matchSlash('/memory')).toBeNull()
    return filterSlashCommands('/').map(m => m.cmd.name)
  })
  expect(menus[0]).toEqual(menus[1])
})

it('resolves generic catalog.* features automatically for any runtime without vendor wiring', () => {
  session('future-agent', {
    'catalog.mcp': true,
    'catalog.mcp.manage': true,
    'catalog.plugins': true,
    'catalog.skills': true,
    'catalog.agents': true,
  })
  expect(feature(get(), 'mcp')).toBeDefined()
  expect(feature(get(), 'manageMcp')).toBeDefined()
  expect(feature(get(), 'plugins')).toBeDefined()
  expect(feature(get(), 'skills')).toBeDefined()
  expect(feature(get(), 'agents')).toBeDefined()
})

it('requires explicit opt-in and all provider dependencies', () => {
  session('grok', {})
  expect(extension(get(), 'grok.memory')).toBe(false)
  expect(sessionCapability(get(), 'compact')).toBe(false)
  session('grok', { 'grok.memory': false, 'grok.memory.manage': true,
    'grok.mode': true, 'catalog.mcp.toggleTool': true, 'host.goal.manage': true })
  expect(extension(get(), 'grok.memory', true)).toBe(false)
  expect(extension(get(), 'grok.mode')).toBe(false)
  expect(extension(get(), 'catalog.mcp.toggleTool')).toBe(false)
  expect(extension(get(), 'host.goal', true)).toBe(false)
  session('grok', { 'grok.memory': true, 'grok.memory.manage': true,
    permissions: true, 'grok.mode': true, 'catalog.mcp': true, 'catalog.mcp.manage': true, 'catalog.mcp.toggleTool': true, 'host.goal': true, 'host.goal.manage': true })
  expect(matchSlash('/dream')).toBeTruthy()
  expect(extension(get(), 'grok.mode')).toBe(true)
  expect(extension(get(), 'catalog.mcp.toggleTool')).toBe(true)
  expect(extension(get(), 'host.goal', true)).toBe(true)
})

it('hides another provider’s actions even if a driver advertises all their grants', async () => {
  session('sample', { commands: true, 'grok.memory': true, 'grok.memory.manage': true,
    'grok.personas': true, 'host.goal': true })
  expect(matchSlash('/memory')).toBeNull()
  expect(matchSlash('/dream')).toBeNull()
  expect(sessionExtension(get(), 'grok.personas')).toBe(false)
  expect(sessionExtension(get(), 'host.goal')).toBe(true)
  set({ catalogs: { commands: { key: catalogKey(get(), 'commands')!, data: [{ name: 'workflow' }] } } })
  expect(matchSlash('/workflow')?.cmd.source).toBe('agent')
  await get().refreshMemory()
  expect(transport.providers.grok.memoryList).not.toHaveBeenCalled()
})

it('rejects unregistered management actions even when a Host advertises them', () => {
  session('grok', { 'grok.recap': true, 'grok.recap.manage': true })
  expect(extension(get(), 'grok.recap')).toBe(true)
  expect(extension(get(), 'grok.recap', true)).toBe(false)
})

it('requires the plugin inventory grant before managing installed plugins', () => {
  session('grok', { 'catalog.plugins.manage': true })
  expect(extension(get(), 'catalog.plugins', true)).toBe(false)
  session('grok', { 'catalog.plugins': true, 'catalog.plugins.manage': true })
  expect(extension(get(), 'catalog.plugins', true)).toBe(true)
})

it('lets an independent goal engine opt in with no provider grants', () => {
  const caps = { 'host.goal': true, 'host.goal.manage': true }
  session('example', caps)
  expect(sessionExtension(get(), 'host.goal', true)).toBe(true)
  expect(sessionExtension(get(), 'grok.memory')).toBe(false)
  session('example', { ...caps, 'host.goal': false })
  expect(sessionExtension(get(), 'host.goal', true)).toBe(false)
})

it('drops a late goal read after switching out and back to the same provider and session', async () => {
  const caps = { 'host.goal': true }
  session('one', caps)
  let resolve!: (v: Awaited<ReturnType<typeof transport.goalStatus>>) => void
  vi.mocked(transport.goalStatus).mockReturnValueOnce(new Promise(done => { resolve = done }))
  const pending = get().goalStatus()
  const current = currentExtension(get, 'host.goal')
  session('two', caps)
  session('one', caps)
  expect(current()).toBe(false)
  resolve({ goal: { status: 'active', objective: 'late' } } as never)
  await pending
  expect(get().goalState).toBeUndefined()
  set({ sessionId: undefined, runtimes: [runtimeInfo('one', caps), runtimeInfo('two', caps)] })
  const original = currentExtension(get, 'host.goal')
  set(chooseRuntime(get(), 'two'))
  set(chooseRuntime(get(), 'one'))
  expect(original()).toBe(false)
})

it.each(['dsh', 'any-id'])('requires image handshake and current model support for %s', id => {
  const caps = { images: true, imageHandshake: true, modelCatalog: true }
  session(id, caps)
  expect(canUseImages(get())).toBe(false)
  set({ modelCatalogScope: workspaceScope(get()), modelImages: true, currentModelId: 'text', models: [] })
  expect(canUseImages(get())).toBe(true)
  set({ models: [{ modelId: 'text', name: 'Text', supportsImages: false }] })
  expect(canUseImages(get())).toBe(false)
  set({ models: [], runtimes: [runtimeInfo(id, { ...caps, images: false })] })
  expect(canUseImages(get())).toBe(false)
  set({ runtimes: [runtimeInfo(id, caps)], workspaceEpoch: 123456 })
  expect(canUseImages(get())).toBe(false)
})

it('gates plugin controls strictly by per-action grants and refreshes on capability changes', () => {
  const manage = { 'catalog.plugins': true, 'catalog.plugins.manage': true }
  session('agy', { ...manage, 'catalog.plugins.toggle': true })
  expect(feature(get(), 'managePlugins')?.toggle).toBeDefined()
  expect(feature(get(), 'managePlugins')?.checkUpdates).toBeUndefined()
  session('opencode', { ...manage, 'catalog.plugins.check': true, 'catalog.plugins.update': true })
  expect(feature(get(), 'managePlugins')?.toggle).toBeUndefined()
  expect(feature(get(), 'managePlugins')?.update).toBeDefined()
  session('opencode', { ...manage, 'catalog.plugins.check': true, 'catalog.plugins.update': false })
  expect(feature(get(), 'managePlugins')?.checkUpdates).toBeDefined()
  expect(feature(get(), 'managePlugins')?.update).toBeUndefined()
  session('opencode', { 'catalog.plugins': true, 'catalog.plugins.check': true })
  expect(feature(get(), 'managePlugins')).toBeUndefined()
})
