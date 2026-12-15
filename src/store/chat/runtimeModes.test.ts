import { beforeEach, expect, it, vi } from 'vitest'
import { transport } from '../../api/client'
import { useChatStore } from '../chat'
import { handleExtMiscEvent } from './events/extMisc'
import { chooseRuntime } from './runtimes'
import { changeRuntimeMode, modeAccess } from './runtimeModes'
import { workspaceScope } from './workspace'
import { canUseImages } from './modelCatalog'

vi.mock('../../api/client', () => ({ transport: {
  onEvent: vi.fn(), setRuntimeMode: vi.fn(), newSession: vi.fn(), prompt: vi.fn(),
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
