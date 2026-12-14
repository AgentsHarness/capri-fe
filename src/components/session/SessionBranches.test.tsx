import { StrictMode } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { transport } from '../../api/client'
import type { BranchResult } from '../../api/rpc/runtimes'
import { openBranches } from '../../commands/runtime'
import { useChatStore } from '../../store/chat'
import { useUiStore } from '../../store/ui'
import { SessionBranches } from './SessionBranches'

const target = { runtimeId: 'other', cwd: '/repo' }
const forkSession = vi.fn(async () => {})
const runtime = { name: 'Other', id: 'other', available: true, capabilityVersion: 5 }

beforeEach(() => {
  forkSession.mockClear()
  useChatStore.setState({
    sessionId: 'opaque', hostId: 'device', runtimeHost: 'device', cwd: target.cwd, conn: 'ready', workspaceEpoch: 1,
    runtimes: [{ ...runtime, capabilities: { fork: true } }],
    sessions: [{ ...target, sessionId: 'opaque' }], forkSession,
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  useUiStore.getState().closeOverlay()
})

it('selects a repeated prompt by its provider ID on a fork-only session', async () => {
  const read = vi.spyOn(transport, 'sessionBranch').mockResolvedValue({ messages: [
    { entryId: 'first', text: 'same' }, { entryId: 'second', text: 'same' },
  ] })
  openBranches()
  render(<StrictMode><SessionBranches /></StrictMode>)
  fireEvent.click((await screen.findAllByText('same'))[1])
  expect(read).toHaveBeenCalledTimes(1)
  expect(read).toHaveBeenCalledWith('opaque', 'list', undefined, target)
  expect(forkSession).toHaveBeenCalledWith({ entryId: 'second' })
  expect(useUiStore.getState().overlay).toBeNull()
})

it('keeps the leaf and non-selectable nodes visible on a tree-only session', async () => {
  useChatStore.setState({ runtimes: [{ ...runtime, capabilities: { branchTree: true } }] })
  vi.spyOn(transport, 'sessionBranch').mockResolvedValue({ leafId: 'a', tree: [
    { entryId: 'q', text: 'question', role: 'user', depth: 0, leaf: false, forkable: true },
    { entryId: 'a', text: 'answer', role: 'assistant', depth: 1, leaf: true, forkable: false },
  ] })
  openBranches('tree')
  render(<SessionBranches />)
  const question = await screen.findByRole('button', { name: /question/ })
  expect(question).toBeDisabled()
  expect(screen.getByRole('button', { name: /answer.*当前/ })).toBeDisabled()
  fireEvent.click(question)
  expect(forkSession).not.toHaveBeenCalled()
})

it('drops the previous connection’s response after returning to the same session', async () => {
  let resolve!: (data: BranchResult) => void
  const late = new Promise<BranchResult>(done => { resolve = done })
  vi.spyOn(transport, 'sessionBranch').mockReturnValue(late)
  openBranches()
  render(<SessionBranches />)
  act(() => useChatStore.setState({ workspaceEpoch: 2 }))
  await act(async () => { resolve({ messages: [{ entryId: 'old', text: 'old' }] }) })
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(useUiStore.getState().overlay).toBeNull()
})
