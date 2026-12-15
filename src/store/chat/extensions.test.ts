import { beforeEach, expect, it, vi } from 'vitest'
import { filterSlashCommands, matchSlash } from '../../commands/registry'
import { transport } from '../../api/client'
import { useChatStore } from './store'
import { catalogKey } from './commandCatalog'
import { currentExtension, extension, sessionExtension } from './extensions'
import { canUseImages } from './modelCatalog'
import { workspaceScope } from './workspace'
import { chooseRuntime, sessionCapability } from './runtimes'

vi.mock('../../api/client', () => ({ transport: {
  onEvent: vi.fn(), settings: vi.fn(async () => ({})), goalSet: vi.fn(), goalStatus: vi.fn(),
  mcpList: vi.fn(), memoryList: vi.fn(), prompt: vi.fn(),
} }))

const { getState: get, setState: set } = useChatStore
function driver(id: string, capabilities: Record<string, boolean>, capabilityVersion = 9) {
  return { id, name: 'Demo', capabilities, capabilityVersion, available: true }
}
function session(id: string, caps: Record<string, boolean>, version = 9) {
  set({ hostId: 'h', selectedHostId: 'h', runtimeHost: 'h', runtimeChoice: id,
    sessions: [{ sessionId: 'opaque', runtimeId: id, cwd: '/a' }], sessionId: 'opaque', cwd: '/a',
    runtimes: [driver(id, caps, version)], conn: 'ready', guestIdentity: undefined, historyLoading: false,
    newSessionPending: false, models: [], workspaceEpoch: (get().workspaceEpoch ?? 0) + 1 })
}

beforeEach(() => { vi.clearAllMocks() })

it('gates every private read, management path and fallback on a matching handshake', async () => {
  const caps = { 'grok.memory': true, 'host.goal': true, 'grok.mcp': true, 'grok.mcp.auth': true }
  session('sample', caps)
  expect(matchSlash('/memory')).toBeTruthy()
  expect(matchSlash('/dream')).toBeNull()
  expect(extension(get(), 'grok.mcp.auth')).toBe(true)
  expect(extension(get(), 'grok.mcp.call')).toBe(false)
  await get().goalSet('blocked')
  await expect(get().mcpToggle('one', true)).rejects.toThrow()
  expect(transport.goalSet).not.toHaveBeenCalled()
  for (const patch of [{ runtimeHost: undefined }, { selectedHostId: 'other' }, { guestIdentity: {} as never }, { conn: 'offline' as const }]) {
    session('sample', caps)
    set(patch)
    expect(sessionExtension(get(), 'grok.memory')).toBe(false)
    expect(matchSlash('/goal')).toBeNull()
    await get().goalStatus()
    await get().refreshMemory()
  }
  expect(transport.settings).not.toHaveBeenCalled()
  expect(transport.memoryList).not.toHaveBeenCalled()
  expect(transport.goalStatus).not.toHaveBeenCalled()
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

it('requires named opt-in from v9 onward and honors all explicit vetoes', () => {
  for (const version of [1, 2, 3, 4, 5, 6, 7, 8, 9]) {
    session('grok', {}, version)
    expect(extension(get(), 'grok.memory')).toBe(version < 3)
    expect(sessionCapability(get(), 'compact')).toBe(false)
    session('grok', { grokExtensions: true }, version)
    expect(extension(get(), 'grok.memory', true)).toBe(version < 9)
    session('grok', { grokExtensions: true, 'grok.memory': false, 'grok.memory.manage': true }, version)
    expect(extension(get(), 'grok.memory', true)).toBe(false)
    session('grok', { grokExtensions: false, 'grok.memory': true }, version)
    expect(extension(get(), 'grok.memory')).toBe(false)
  }
  session('custom', { 'grok.memory': true, 'grok.memory.manage': true })
  expect(matchSlash('/dream')).toBeTruthy()
  set({ runtimes: [driver('custom', { 'grok.memory': true, 'grok.memory.manage': false })] })
  expect(matchSlash('/dream')).toBeNull()
  expect(matchSlash('/memory')).toBeTruthy()
})

it('applies provider dependencies to both extension and session checks across the v9 boundary', () => {
  for (const version of [8, 9, 10, 11]) {
    const provider = version < 10 ? 'sample' : 'grok'
    session(provider, { billing: true, grokExtensions: true }, version)
    expect(sessionCapability(get(), 'billing')).toBe(version === 8)
    expect(extension(get(), 'grok.billing')).toBe(version === 8)
    session(provider, { 'grok.billing': true, 'grok.mode': true, 'grok.mcp.auth': true, 'host.goal.manage': true }, version)
    expect(sessionCapability(get(), 'billing')).toBe(false)
    expect(extension(get(), 'grok.billing')).toBe(false)
    expect(extension(get(), 'grok.mode')).toBe(false)
    expect(extension(get(), 'grok.mcp.auth')).toBe(false)
    expect(extension(get(), 'host.goal', true)).toBe(false)
    session(provider, { billing: true, 'grok.billing': true, permissions: true, 'grok.mode': true,
      'grok.mcp': true, 'grok.mcp.auth': true, 'host.goal': true, 'host.goal.manage': true }, version)
    expect(sessionCapability(get(), 'billing')).toBe(true)
    expect(extension(get(), 'grok.mode')).toBe(true)
    expect(extension(get(), 'grok.mcp.auth')).toBe(true)
    expect(extension(get(), 'host.goal', true)).toBe(true)
  }
})

it('v10 hides another provider’s actions even if a driver advertises all their grants', async () => {
  const caps = { commands: true, grokExtensions: true, 'grok.memory': true, 'grok.memory.manage': true,
    'grok.billing': true, billing: true, 'host.goal': true }
  session('sample', caps, 9)
  expect(matchSlash('/memory')).toBeTruthy()
  expect(sessionCapability(get(), 'billing')).toBe(true)
  session('sample', caps, 10)
  expect(matchSlash('/memory')).toBeNull()
  expect(matchSlash('/dream')).toBeNull()
  expect(sessionCapability(get(), 'billing')).toBe(false)
  expect(sessionExtension(get(), 'host.goal')).toBe(true)
  set({ catalogs: { commands: { key: catalogKey(get(), 'commands')!, data: [{ name: 'workflow' }] } } })
  expect(matchSlash('/workflow')?.cmd.source).toBe('agent')
  await get().refreshMemory()
  expect(transport.memoryList).not.toHaveBeenCalled()
})

it('rejects unregistered management actions even when a Host advertises them', () => {
  session('sample', { 'grok.plugins': true, 'grok.plugins.manage': true })
  expect(extension(get(), 'grok.plugins')).toBe(true)
  expect(extension(get(), 'grok.plugins', true)).toBe(false)
})

it('v10 lets an independent goal engine opt in with Grok extensions disabled', () => {
  const caps = { grokExtensions: false, 'grok.memory': true, 'host.goal': true, 'host.goal.manage': true }
  session('example', caps, 9)
  expect(sessionExtension(get(), 'host.goal')).toBe(false)
  session('example', caps, 10)
  expect(sessionExtension(get(), 'host.goal', true)).toBe(true)
  expect(sessionExtension(get(), 'grok.memory')).toBe(false)
  session('example', { ...caps, 'host.goal': false }, 10)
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
  set({ sessionId: undefined, runtimes: [driver('one', caps), driver('two', caps)] })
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
  set({ models: [], runtimes: [driver(id, { ...caps, images: false })] })
  expect(canUseImages(get())).toBe(false)
  set({ runtimes: [driver(id, caps)], workspaceEpoch: 123456 })
  expect(canUseImages(get())).toBe(false)
})
