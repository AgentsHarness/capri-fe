import { beforeEach, expect, it, vi } from 'vitest'
import { native as actions } from '../../api/rpc/native'
import { matchSlash } from '../../commands/registry'
import { entryFoldable } from '../../scrollback/entryState'
import { connectedRuntime } from '../../test/runtime'
import { useUiStore } from '../ui'
import { extensionScope, sessionExtension } from './extensions'
import { sessionInUse } from './workspace'
import { nativeAllowed, nativeBusy, runNative } from './native'
import { findThreadEntry, type ThreadHit } from './threadSearch'
import { sideText } from './sideQuestion'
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
  workspaceEpoch: 1, entries: [], sessionInUseScope: undefined })
})

it('locks DSH on a native read rejection, preserves history and stops subsequent reads', async () => {
  const entries = [{ id: 'history', kind: 'user' as const, text: 'saved' }]
  set({ entries })
  const scope = extensionScope(get())
  const occupied = { httpStatus: 409, code: 'session_in_use' }
  native.mockRejectedValueOnce({ httpStatus: 409 }).mockRejectedValueOnce(occupied)
  await expect(runNative(scope, actions.schedules)).rejects.toMatchObject({ httpStatus: 409 })
  expect(sessionInUse(get())).toBe(false)
  await expect(runNative(scope, actions.schedules)).rejects.toBe(occupied)
  expect(sessionInUse(get())).toBe(true)
  expect(get().entries).toEqual(entries)
  expect(sessionExtension(get(), 'dsh.schedule')).toBe(false)
  await expect(runNative(scope, actions.schedules)).rejects.toThrow()
  expect(native).toHaveBeenCalledTimes(2)
})

it('ignores late ownership errors after cancellation or reopening the same session', async () => {
  const controller = new AbortController()
  const occupied = { code: 'session_in_use' }
  native.mockRejectedValue(occupied)
  const scope = extensionScope(get())
  const cancelled = runNative(scope, actions.schedules, {}, controller.signal)
  controller.abort()
  await expect(cancelled).rejects.toBe(occupied)
  expect(sessionInUse(get())).toBe(false)
  const old = runNative(scope, actions.schedules)
  set({ workspaceEpoch: 2 })
  await expect(old).rejects.toBe(occupied)
  expect(nativeAllowed(get(), actions.schedules)).toBe(true)
})

it('prefills a scoped DSH operation without submitting or carrying hidden branch values', async () => {
  await matchSlash('/loop')!.cmd.run('5m test 🔍')
  expect(useUiStore.getState().overlay).toEqual({ kind: 'schedule', scope: extensionScope(get()), seconds: 300, prompt: 'test 🔍' })
  expect(native).not.toHaveBeenCalled()
})

it('rejects stale operation results and scopes both reads and edits to a connected owner', async () => {
  const scope = extensionScope(get())
  const { newSchedule: create, schedules: list } = actions
  set({ conn: 'busy' })
  expect(nativeBusy(get(), create)).toBe(false)
  native.mockImplementationOnce(async () => {
    set({ workspaceEpoch: 2 })
    return { id: 'obsolete' }
  })
  await expect(runNative(scope, list, {})).rejects.toThrow()
  await expect(runNative(scope, list, {})).rejects.toThrow()
  set({ workspace: { version: 1, mkdir: false } })
  expect(nativeAllowed(get(), create)).toBe(false)
  await expect(runNative(extensionScope(get()), create, {})).rejects.toThrow()
  set({ guestIdentity: {} as never })
  expect(nativeAllowed(get(), list)).toBe(false)
  await expect(runNative(extensionScope(get()), list, {})).rejects.toThrow()
  expect(native).toHaveBeenCalledTimes(1)
})

it('lets an unloaded historical side reply expand while an unanswered Grok question stays open', () => {
  const entry = { id: 'question', kind: 'btw' as const, question: 'history' }
  expect(entryFoldable({ ...entry, sideId: 'saved' })).toBe(true)
  expect(entryFoldable({ ...entry, streaming: true })).toBe(false)
})

it('keeps runtime context and tool output out of the side reply, including a cancelled reply', () => {
  const events = [
    { type: 'turn/end', data: { reason: { kind: 'aborted' } } },
    { type: 'tool/result', data: { content: [{ type: 'text', text: 'raw' }] } },
    { type: 'user/message', data: { source: { kind: 'skill-catalog' }, content: [{ type: 'text', text: 'hidden' }] } },
    { type: 'user/message', data: { source: { kind: 'user' }, content: [{ type: 'text', text: 'question' }] } },
  ]
  expect(sideText(events)).toEqual({ question: 'question', answer: '已停止' })
  const answer = { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: 'visible' }] } } }
  expect(sideText([answer, ...events.slice(1)])).toEqual({ question: 'question', answer: 'visible' })
})

it('attaches a side question to its own row and leaves the parent turn active', async () => {
  set({ conn: 'busy', currentPromptId: 'parent' })
  native.mockResolvedValueOnce({ id: 'child' })
  await matchSlash('/btw')!.cmd.run(' side question ')
  expect(get().entries).toMatchObject([{ kind: 'btw', question: 'side question', streaming: true, sideId: 'child' }])
  expect(get().currentPromptId).toBe('parent')
})

it('locates the exact turn for a repeated occurrence, waiting for older history if needed', () => {
  const hit: ThreadHit = { turnId: 't', itemId: 'item', branchEntryId: 'first', snippet: 'needle', snippetMatchRange: { start: 0, end: 6 } }
  const entries: ReturnType<typeof get>['entries'] = [
    { id: 'u1', kind: 'user', text: 'needle' },
    { id: 'a1', kind: 'assistant', text: 'first answer', branchEntryId: 'first' },
    { id: 'u2', kind: 'user', text: 'needle' },
    { id: 'a2', kind: 'assistant', text: 'second answer', branchEntryId: 'second' },
  ]
  expect(findThreadEntry(entries.slice(2), hit, false)).toBeUndefined()
  expect(findThreadEntry(entries, hit, true)).toBe('u1')
  expect(findThreadEntry(entries, { ...hit, branchEntryId: 'second' }, true)).toBe('u2')
  expect(findThreadEntry(entries, { ...hit, branchEntryId: undefined }, true)).toBeUndefined()
})

it('accepts Pi retry signals only for the active session and clears the stop target', () => {
  set({ ...connectedRuntime('pi', { 'pi.session': true, 'pi.session.manage': true }),
    sessions: [{ ...target, runtimeId: 'pi' }], conn: 'busy', retrying: undefined })
  get().handleEvent({ type: 'status', sessionId: 'other', retrying: true, text: '' })
  expect(get().retrying).toBeUndefined()
  get().handleEvent({ type: 'status', sessionId: target.sessionId, retrying: true, text: '' })
  expect(get().retrying).toBe(true)
  get().handleEvent({ type: 'status', sessionId: target.sessionId, retrying: false, text: '' })
  expect(get().retrying).toBe(false)
})
