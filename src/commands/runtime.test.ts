import { applyCatalog } from '../store/chat/modelCatalog'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { transport } from '../api/client'
import { useChatStore } from '../store/chat'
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
      commands: true, contextUsage: true, modelSwitch: true, reasoningEffort: true,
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
    expect(literalSlashPayload('\\/my-tool', 'pi')).toBe(' /my-tool')
    expect(literalSlashPayload(' /my-tool', 'pi')).toBe(' /my-tool')
    expect(literalSlashPayload('/my-tool', 'pi')).toBe('/my-tool')
    expect(literalSlashPayload('\\/my-tool', 'grok')).toBe('/my-tool')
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
    expect(matchSlash('/plan')).toBeTruthy()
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
    await matchSlash('/clear-queue')!.cmd.run('')
    expect(transport.queueClear).toHaveBeenCalledWith(sessionId)
    await useChatStore.getState().compactSession('keep names')
    expect(transport.compactSession).toHaveBeenCalledWith(sessionId, 'keep names', false)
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
    expect(transport.sessionBranch).toHaveBeenCalledWith(sessionId, 'fork', 'u1')
    expect(next).not.toHaveBeenCalled()
    expect(useChatStore.getState().branchDraft).toBeUndefined()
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
