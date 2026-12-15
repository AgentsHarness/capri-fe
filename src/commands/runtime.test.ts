import { applyQueueChanged } from '../store/promptQueue'
import { applyCatalog } from '../store/chat/modelCatalog'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { transport } from '../api/client'
import { useChatStore } from '../store/chat'
import { useUiStore } from '../store/ui'
import { runtimeDefault, setRuntimeDefault, runtimeFollowUp, setRuntimeFollowUp } from '../store/chat/runtimes'
import { catalogKey } from '../store/chat/commandCatalog'
import { filterSlashArgs, literalSlashPayload, matchSlash, mergedSlashCommands } from './registry'

vi.mock('../api/client', () => ({ transport: {
  onEvent: vi.fn(), setModel: vi.fn(), compactSession: vi.fn(), sessionBranch: vi.fn(), queueClear: vi.fn(),
} }))

const sessionId = `pi_${'3'.repeat(32)}`
const models = { currentModelId: 'demo/shared', reasoningEffort: 'low', availableModels: [
  { modelId: 'demo/shared', name: 'Demo', reasoningEfforts: ['off', 'low', 'high'] },
  { modelId: 'other/demo', name: 'Demo', reasoningEfforts: ['medium'] },
] }

beforeEach(() => {
  vi.clearAllMocks()
  useChatStore.setState({
    conn: 'ready', sessionId, cwd: '/project', hostId: 'test', runtimeHost: 'test', entries: [],
    runtimes: [{ id: 'pi', name: 'Pi', available: true, capabilities: {
      commands: true, modelCatalog: true, contextUsage: true, modelSwitch: true, reasoningEffort: true,
      compact: true, clone: true, fork: true, queueClear: true,
    } }],
    refreshSessionStats: vi.fn(), refreshSessionLists: vi.fn(),
  })
  const key = catalogKey(useChatStore.getState(), 'commands')!
  useChatStore.setState({ catalogs: { commands: { key, data: [{ name: 'my-tool' }, { name: 'skill:review', source: 'skill' }, { name: 'MODEL' }] } } })
  applyCatalog(useChatStore.getState(), useChatStore.setState, models)
  vi.mocked(transport.setModel).mockImplementation(async (id, effort) => ({ models: { ...models, currentModelId: id, reasoningEffort: effort } }))
})

describe('runtime command routing', () => {
  it('keeps literal prompts out of the native slash dispatcher', () => {
    expect(literalSlashPayload('\\/my-tool', true)).toBe(' /my-tool')
    expect(literalSlashPayload(' /my-tool', true)).toBe(' /my-tool')
    expect(literalSlashPayload('/my-tool', true)).toBe('/my-tool')
    expect(literalSlashPayload('\\/my-tool', false)).toBe('/my-tool')
  })

  it('filters before alias matching, prioritizes local controls and isolates workspaces', () => {
    expect(mergedSlashCommands().filter((c) => c.name.toLowerCase() === 'model')).toHaveLength(1)
    expect(matchSlash('/skill:review')?.cmd.source).toBe('skill')
    for (const line of ['/plan', '/grok-workspace-only', '/cost', '/tree', '/always-approve']) expect(matchSlash(line)).toBeNull()
    expect(matchSlash('/context')).toBeTruthy()
    useChatStore.setState({ hostId: 'another' })
    expect(matchSlash('/my-tool')).toBeNull()
    expect(filterSlashArgs('/effort ')).toHaveLength(0)
    useChatStore.setState({ sessionId: 'grok-session' })
    expect(matchSlash('/plan')).toBeNull()
    useChatStore.setState({ runtimeHost: 'another', runtimes: undefined })
    expect(matchSlash('/plan')).toBeNull()
    expect(matchSlash('/my-tool')).toBeNull()
  })

  it('uses provider identifiers and rejects an unsupported level before switching', async () => {
    expect(filterSlashArgs('/model other/demo ').map((r) => r.arg.insertText)).toEqual(['other/demo medium'])
    const cmd = matchSlash('/model')!.cmd
    await cmd.run('other/demo high')
    expect(useChatStore.getState().entries.at(-1)?.kind).toBe('error')
    expect(transport.setModel).not.toHaveBeenCalled()
    await cmd.run('other/demo medium')
    expect(transport.setModel).toHaveBeenCalledWith('other/demo', 'medium', sessionId)
    await matchSlash('/effort')!.cmd.run('high')
    expect(transport.setModel).toHaveBeenCalledTimes(1)
    expect(useChatStore.getState().currentModelId).toBe('other/demo')
  })

  it('routes clear and compact to the selected session and never starts compact while busy', async () => {
    applyQueueChanged({ hostQueue: true, entries: [{ id: 'q', text: 'queued', behavior: 'followUp' }] }, sessionId)
    await matchSlash('/clear-queue')!.cmd.run('')
    expect(transport.queueClear).toHaveBeenCalledWith(sessionId)
    await useChatStore.getState().compactSession('keep names')
    expect(transport.compactSession).toHaveBeenCalledWith(sessionId, 'keep names')
    useChatStore.setState({ conn: 'busy' })
    for (const line of ['/model', '/effort', '/compact']) expect(matchSlash(line)).toBeNull()
    await useChatStore.getState().compactSession('busy')
    expect(transport.compactSession).toHaveBeenCalledTimes(1)
  })

  it('ignores a late fork reply after leaving its parent', async () => {
    const next = vi.fn()
    useChatStore.setState({ continueSession: next })
    vi.mocked(transport.sessionBranch).mockImplementationOnce(async () => {
      useChatStore.setState({ sessionId: 'another' })
      return { sessionId: 'child', text: 'draft' }
    })
    await useChatStore.getState().forkSession({ entryId: 'u1' })
    expect(transport.sessionBranch).toHaveBeenCalledWith(sessionId, 'fork', 'u1', { cwd: '/project', runtimeId: 'pi' }, expect.any(String))
    expect(next).not.toHaveBeenCalled()
    expect(useChatStore.getState().branchDraft).toBeUndefined()
  })

  it('routes slash commands by the independent history capabilities of an opaque session', async () => {
    const original = useChatStore.getState()
    const forkSession = vi.fn()
    const select = (capabilities: Record<string, boolean>) => useChatStore.setState({
      forkSession, sessionId: 'opaque', sessions: [{ sessionId: 'opaque', cwd: '/project', runtimeId: 'example' }],
      runtimes: [{ id: 'example', name: 'Example', available: true, capabilities }],
      workspace: { version: 1, gitWrite: true, worktree: true },
    })
    try {
      select({ branchTree: true })
      expect(matchSlash('/fork')).toBeNull()
      expect(matchSlash('/clone')).toBeNull()
      await matchSlash('/tree')!.cmd.run('')
      expect(useUiStore.getState().overlay).toMatchObject({ kind: 'branches', tab: 'tree', sessionId: 'opaque' })
      select({ fork: true })
      await matchSlash('/fork')!.cmd.run('')
      expect(useUiStore.getState().overlay).toMatchObject({ kind: 'branches', tab: 'list' })
      expect(forkSession).not.toHaveBeenCalled()
      select({ fork: true, forkCommandClones: true, clone: true, worktreeResume: true, rewindConversation: true })
      await matchSlash('/fork')!.cmd.run('')
      await matchSlash('/fork')!.cmd.run('--no-worktree')
      await matchSlash('/fork')!.cmd.run('--worktree')
      await matchSlash('/clone')!.cmd.run('')
      expect(forkSession.mock.calls).toEqual([[{}], [{ worktree: false }], [{ worktree: true }], []])
      await matchSlash('/rewind')!.cmd.run('')
      expect(useUiStore.getState().overlay?.kind).toBe('rewind')
    } finally {
      useUiStore.getState().closeOverlay()
      useChatStore.setState(original, true)
    }
  })

  it('keeps model and queue preferences scoped to the selected device', () => {
    const state = useChatStore.getState()
    setRuntimeDefault('test', 'pi', { modelId: 'demo/shared', reasoningEffort: 'off' })
    setRuntimeFollowUp(state, 'steer')
    expect(runtimeDefault('test', 'pi')?.reasoningEffort).toBe('off')
    expect(runtimeDefault('another', 'pi')).toBeUndefined()
    expect(runtimeFollowUp(state, 'queue')).toBe('steer')
    expect(runtimeFollowUp({ ...state, hostId: 'another' }, 'queue')).toBe('queue')
    setRuntimeDefault('test', 'pi')
    expect(runtimeDefault('test', 'pi')).toBeUndefined()
  })
})
