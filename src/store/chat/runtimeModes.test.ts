import { beforeEach, expect, it, vi } from 'vitest'
import { transport } from '../../api/client'
import { useChatStore } from '../chat'
import { handleExtMiscEvent } from './events/extMisc'
import { chooseRuntime } from './runtimes'
import { changeRuntimeMode, modeAccess, restoreRuntimeMode } from './runtimeModes'
import { workspaceScope } from './workspace'
import { canUseImages } from './modelCatalog'

vi.mock('../../api/client', () => ({ transport: {
  onEvent: vi.fn(), setRuntimeMode: vi.fn(), newSession: vi.fn(), prompt: vi.fn(), sessionState: vi.fn(),
} }))
const get = useChatStore.getState
const set = useChatStore.setState
const modes = { permission: 'read-only', options: [{ value: 'read-only', name: 'Read Only' }] }
const caps = { sessionModes: true, images: true, imageHandshake: true, modelPreview: true }
const runtimes = ['a', 'b'].map(id => ({ id, name: id, available: true, capabilities: caps }))

beforeEach(() => {
  vi.resetAllMocks()
  set({
    hostId: 'test', runtimeHost: 'test', selectedHostId: 'test', runtimes, runtimeChoice: 'a',
    conn: 'ready', sessionId: undefined, emptyCwd: '/project', sessions: [{ sessionId: 's', runtimeId: 'a' }],
    guestIdentity: undefined, pendingMode: undefined, modeWriting: undefined, workspaceEpoch: 2,
    newSessionPending: false, historyLoading: false, compaction: undefined, turnStartedAt: undefined,
    permissionMode: 'normal', planMode: false, refreshSessions: vi.fn(), refreshSessionStats: vi.fn(), refreshGitInfo: vi.fn(),
  })
})

it('applies both draft controls on creation before the first prompt, without changing global settings', async () => {
  const scope = workspaceScope(get())
  await changeRuntimeMode(get, set, scope, { permission: 'read-only' })
  await changeRuntimeMode(get, set, scope, { plan: true })
  expect(transport.setRuntimeMode).not.toHaveBeenCalled()
  vi.mocked(transport.newSession).mockResolvedValue({ sessionId: 'new', runtimeId: 'a', cwd: '/project' })
  await get().send('hello')
  expect(transport.newSession).toHaveBeenCalledWith(expect.objectContaining({
    runtimeId: 'a', runtimeMode: { permission: 'read-only', plan: true },
  }))
  expect(transport.prompt).toHaveBeenCalledOnce()
  expect(get()).toMatchObject({ pendingMode: undefined, permissionMode: 'normal', planMode: false })
})

it('invalidates draft permissions and negotiated images when switching agents and scopes', async () => {
  const scope = workspaceScope(get())
  await changeRuntimeMode(get, set, scope, { permission: 'full' })
  set({ modelCatalogScope: scope, modelImages: true })
  expect(canUseImages(get())).toBe(true)
  set(chooseRuntime(get(), 'b'))
  expect(canUseImages(get())).toBe(false)
  expect(get().pendingMode).toBeUndefined()
  await changeRuntimeMode(get, set, scope, { permission: 'full' })
  expect(get().pendingMode).toBeUndefined()
  set({ hostId: 'switched' })
  expect(modeAccess(get()).enabled).toBe(false)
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
  expect(get().modeWriting).toBeUndefined()
})
