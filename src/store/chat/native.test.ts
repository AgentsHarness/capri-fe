import { beforeEach, expect, it, vi } from 'vitest'
import { actionBody, initialDraft } from '../../api/rpc/native/forms'
import { matchSlash } from '../../commands/registry'
import { connectedRuntime } from '../../test/runtime'
import { useUiStore } from '../ui'
import { extensionScope } from './extensions'
import { availableActions, hasActions, nativeBusy, runNative } from './native'
import { useChatStore } from './store'

const { native } = vi.hoisted(() => ({ native: vi.fn() }))
vi.mock('../../api/client', () => ({ transport: { onEvent: vi.fn(), providers: { dsh: { native } } } }))

const { getState: get, setState: set } = useChatStore
const target = { sessionId: 'opaque', cwd: '/project' }
beforeEach(() => {
  native.mockReset()
  useUiStore.getState().closeOverlay()
  set({ ...connectedRuntime('dsh', {
    'dsh.schedule': true, 'dsh.schedule.manage': true, 'dsh.sidechat': true, 'dsh.sidechat.manage': true,
  }), ...target, conn: 'ready', selectedHostId: 'h', workspace: { version: 1, mkdir: true },
  sessions: [{ ...target, runtimeId: 'dsh' }], guestIdentity: undefined, historyLoading: false, newSessionPending: false,
  workspaceEpoch: 1, entries: [] })
})

it('prefills a scoped DSH operation without submitting or carrying hidden branch values', async () => {
  for (const [name, args, body] of [
    ['/loop', '5m test 🔍', { kind: 'every', seconds: 300, target: 'current', prompt: 'test 🔍', title: 'test 🔍' }],
    ['/btw', ' side question ', { text: 'side question' }],
  ] as const) {
    await matchSlash(name)!.cmd.run(args)
    const dialog = useUiStore.getState().overlay
    if (dialog?.kind !== 'native' || !dialog.prefill) throw new Error('missing command draft')
    expect(dialog.scope).toBe(extensionScope(get()))
    const entry = availableActions(get()).find(section => section.name === dialog.section)?.actions.find(a => a.action === dialog.prefill?.action)
    if (!entry) throw new Error('unavailable operation')
    const draft = { ...initialDraft(entry, target), ...dialog.prefill.draft, weekdays: 'invalid', destination: 'another' }
    expect(actionBody(entry, draft, target, 'dsh')).toEqual({ ...body, ...target, runtimeId: 'dsh', action: 'create' })
    useUiStore.getState().closeOverlay()
  }
  expect(native).not.toHaveBeenCalled()
})

it('rejects stale operation results and scopes both reads and edits to a connected owner', async () => {
  const scope = extensionScope(get())
  const actions = availableActions(get()).flatMap(group => group.actions)
  const create = actions.find(item => item.key === 'dsh.schedule.manage' && item.action === 'create')!
  const list = actions.find(item => item.key === 'dsh.schedule')!
  set({ conn: 'busy' })
  expect(nativeBusy(get(), create)).toBe(false)
  native.mockImplementationOnce(async () => {
    set({ workspaceEpoch: 2 })
    return { id: 'obsolete' }
  })
  await expect(runNative(scope, list, {})).rejects.toThrow()
  await expect(runNative(scope, list, {})).rejects.toThrow()
  set({ workspace: { version: 1, mkdir: false } })
  expect(availableActions(get()).flatMap(section => section.actions)).not.toContain(create)
  await expect(runNative(extensionScope(get()), create, {})).rejects.toThrow()
  set({ guestIdentity: {} as never })
  expect(hasActions(get())).toBe(false)
  await expect(runNative(extensionScope(get()), list, {})).rejects.toThrow()
  expect(native).toHaveBeenCalledTimes(1)
})
