import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runtimeInfo } from '../../test/runtime'
import { transport } from '../../api/client'
import { publicCommands, type RuntimeCommand } from '../../api/rpc/runtimes'
import { filterSlashCommands, matchSlash, mergedSlashCommands } from '../../commands/registry'
import { useChatStore } from '../../store/chat'
import { commandAccess } from '../../store/chat/commandAccess'
import { catalog, invalidateCatalogs, readCatalog } from '../../store/chat/commandCatalog'
import { runtime } from '../../store/chat/globals'
import { resetSessionState } from '../../store/chat/reset'
import { usePromptQueue } from '../../store/promptQueue'
import { useUiStore } from '../../store/ui'
import { ExtensionsModal } from '../panels/tools/ExtensionsModal'
import { Composer } from './Composer'

vi.mock('../../api/client', () => ({ transport: {
  onEvent: vi.fn(), prompt: vi.fn(async () => {}), cancel: vi.fn(), interject: vi.fn(),
  runtimeCommands: vi.fn(), providers: {
    grok: {},
    catalog: {
      pluginsList: vi.fn(),
      skillsList: vi.fn(),
      hooksList: vi.fn(),
      workflowsList: vi.fn(),
      toggleSkill: vi.fn(),
      changeHook: vi.fn(),
    },
  },
  getConnectionMode: () => 'local', isLocalDirect: () => false, lastLiveEventAt: () => undefined,
} }))

const { getState: get, setState: set } = useChatStore
const remote = vi.mocked(transport.runtimeCommands)
const native = runtimeInfo('custom', { commands: true, followUp: true, fork: true, literalSlashPadding: true })
const extension = runtimeInfo('grok', { commands: true, reservedPromptCommands: true, followUp: true, fork: true, permissions: true,
  catalogRuntimeScoped: true,
  'catalog.plugins': true, 'catalog.hooks': true, 'catalog.skills': true, 'catalog.workflows': true, 'catalog.workflows.manage': true, 'catalog.mcp': true,
  'grok.loop': true, 'grok.mode': true, literalSlashBlock: true })
const sid = 'opaque'

function select(driver = native, cwd = '/one') {
  resetSessionState(set, {
    hostId: 'h', selectedHostId: 'h', runtimeHost: 'h', runtimes: [driver], conn: 'ready',
    sessions: [{ sessionId: sid, runtimeId: driver.id, cwd }], sessionId: sid, cwd, guestIdentity: undefined,
    historyLoading: false, newSessionPending: false, modelWriting: undefined, compaction: undefined,
    turnStartedAt: undefined, openThoughtId: undefined, entries: [], pending: [], models: [],
  })
}

function input(line: string) {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: line } })
}
function enter(ctrlKey = false) {
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter', ctrlKey })
}
function update(commands: RuntimeCommand[], extra = {}) {
  get().handleEvent({ type: 'commands_update', hostId: 'h', sessionId: sid, commands, ...extra })
}
function deferred() {
  let resolve!: (items: RuntimeCommand[]) => void
  const promise = new Promise<RuntimeCommand[]>((done) => { resolve = done })
  return { promise, resolve }
}
function counts() {
  return [remote, transport.providers.catalog.pluginsList, transport.providers.catalog.hooksList, transport.providers.catalog.skillsList, transport.providers.catalog.workflowsList]
    .map((method) => vi.mocked(method).mock.calls.length)
}
function read() { return readCatalog(get, set, 'commands') }

beforeEach(() => {
  vi.clearAllMocks()
  Element.prototype.scrollIntoView = vi.fn()
  window.localStorage.clear()
  remote.mockReset().mockResolvedValue([])
  vi.mocked(transport.providers.catalog.workflowsList).mockResolvedValue([])
  vi.mocked(transport.providers.catalog.hooksList).mockResolvedValue({ hooks: [] })
  vi.mocked(transport.providers.catalog.skillsList).mockResolvedValue([])
  vi.mocked(transport.providers.catalog.pluginsList).mockResolvedValue({ plugins: [], hooks: [], skills: [] })
  useUiStore.setState({ overlay: null })
  usePromptQueue.setState({ sessionId: sid, queue: [], sending: false })
  select()
})

afterEach(() => { vi.restoreAllMocks() })

describe('command discovery through the composer', () => {
  it('applies ownership errors only to catalogs scoped to this session', async () => {
    select(extension)
    const occupied = { code: 'session_in_use' }
    vi.mocked(transport.providers.catalog.pluginsList).mockRejectedValueOnce(occupied)
    await readCatalog(get, set, 'plugins')
    expect(commandAccess(get()).prompt).toBe(true)
    vi.mocked(transport.providers.catalog.skillsList).mockRejectedValueOnce(occupied)
    await readCatalog(get, set, 'skills')
    expect(commandAccess(get()).status).toBe('occupied')
    await readCatalog(get, set, 'skills', true)
    expect(transport.providers.catalog.skillsList).toHaveBeenCalledTimes(1)
  })

  it('opens the host plugin inventory before a session exists without reading session lists', async () => {
    select(extension)
    set({ sessionId: undefined, runtimeChoice: extension.id })
    vi.mocked(transport.providers.catalog.pluginsList).mockResolvedValueOnce({ plugins: [{ name: 'installed' }], skills: [], hooks: [] })
    render(<><Composer /><ExtensionsModal /></>)
    expect(matchSlash('/skills')).toBeNull()
    expect(matchSlash('/mcps')).toBeTruthy()
    input('/plugins')
    await act(async () => { enter() })
    expect(screen.getByText('installed')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'hooks' })).toBeNull()
    expect(counts()).toEqual([0, 1, 0, 0, 0])
  })

  it('counts cold start, repeated open, typing, real notifications, tab switches and refresh separately', async () => {
    select(extension)
    render(<><Composer /><ExtensionsModal /></>)
    expect(counts()).toEqual([0, 0, 0, 0, 0])
    for (const line of ['/', '', '/', '/w', '/wo', '/wor', '/work', '/workflow', '', '/']) input(line)
    await act(async () => { await read() })
    expect(counts()).toEqual([1, 0, 0, 0, 0])
    expect(remote).toHaveBeenCalledWith(sid, 'grok', '/one')
    act(() => update([{ name: 'publish' }]))
    expect(screen.getByText('/publish')).toBeInTheDocument()
    expect(counts()).toEqual([1, 0, 0, 0, 0])
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '刷新' })) })
    expect(counts()).toEqual([2, 0, 0, 0, 0])
    await act(async () => { get().handleEvent({ type: 'plugins_changed', sessionId: sid, update: { sessionUpdate: 'plugins_changed' } } as never) })
    expect(counts()).toEqual([3, 0, 0, 0, 0])
    for (const line of ['/workflow ', '/workflow x', '/workflow ', '', '/workflow ']) input(line)
    await act(async () => {})
    expect(counts()).toEqual([3, 0, 0, 0, 1])
    input('/workflows')
    enter()
    expect(useUiStore.getState().overlay).toEqual({ kind: 'extensions', tab: 'workflows' })
    for (const tab of ['hooks', 'plugins', 'skills', 'workflows', 'plugins', 'hooks', 'skills']) {
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: tab })) })
    }
    expect(counts()).toEqual([3, 1, 1, 1, 1])
    act(() => set({ hooksVersion: get().hooksVersion + 1 }))
    expect(counts()).toEqual([3, 1, 1, 1, 1])
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'hooks' })) })
    expect(counts()).toEqual([3, 1, 2, 1, 1])
  })

  it('uses the same claims for aliases, ranking, help, disabled items and qualified skills', async () => {
    remote.mockResolvedValue(publicCommands([
      { name: 'Config', description: 'hidden override' }, { name: 'ClEaR' }, { name: 'compact' },
      { name: 'deploy', aliases: ['Publish', 'prefs', 'PUBLISH'], invocation: '/native:Deploy', argHint: '环境' },
      { name: 'publish-extra' }, { name: 'PUBLISH' }, { name: 'bad', invocation: '/settings' },
      { name: 'review', source: 'skill', qualifiedName: 'team:review' },
      { name: 'Review', source: 'skill', qualifiedName: 'home:review' },
      { name: 'deploy', source: 'skill', qualifiedName: 'user:deploy' },
      { name: 'skip', aliases: ['SK'], source: 'skill', enabled: false },
      { name: 'settings', source: 'skill', qualifiedName: 'plugin:settings' },
      { name: 'unsafe', invocation: '/cmd --do-something', url: 'https://example.com' },
    ]))
    await read()
    expect(filterSlashCommands('/PUBLISH')[0].cmd.name).toBe('deploy')
    expect(matchSlash('/publish')?.cmd.aliases).toEqual(['Publish', 'native:Deploy'])
    expect(matchSlash('/review')).toBeNull()
    for (const token of ['unsafe', 'bad', 'compact', 'plan']) expect(matchSlash(`/${token}`)).toBeNull()
    expect(matchSlash('/config')?.cmd.name).toBe('settings')
    expect(matchSlash('/clear')?.cmd.name).toBe('new')
    const names = mergedSlashCommands().map((c) => c.name)
    expect(names).toEqual(expect.arrayContaining(['team:review', 'home:review', 'plugin:settings', 'user:deploy']))
    render(<Composer />)
    input('/help')
    enter()
    const help = get().entries.at(-1) as { text: string }
    expect(help.text).toContain('/deploy / /Publish / /native:Deploy 环境')
    expect(help.text).toContain('/home:review')
    expect(help.text).not.toContain('hidden override')
    input('/pReFs')
    enter(true)
    expect(useUiStore.getState().overlay).toEqual({ kind: 'settings' })
    act(() => useUiStore.setState({ overlay: null }))
    for (const line of ['/SK args', '/skip', '/compact note', '/plan', '/review', '/review args', '/bad']) {
      input(line)
      enter()
      expect(screen.getByRole('textbox')).toHaveValue(line)
    }
    expect(transport.prompt).not.toHaveBeenCalled()
    input('/pUbLiSh --tag "a  b"  中文')
    enter()
    await waitFor(() => expect(transport.prompt).toHaveBeenCalledWith(
      [{ type: 'text', text: '/native:Deploy --tag "a  b"  中文' }], expect.objectContaining({ sessionId: sid, promptId: expect.any(String) })))
  })

  it('allows an explicit pick for an ambiguous bare skill but never guesses on Enter', async () => {
    remote.mockResolvedValue([
      { name: 'review', source: 'skill', qualifiedName: 'team:review' },
      { name: 'review', source: 'skill', qualifiedName: 'user:review' },
    ])
    await read()
    render(<Composer />)
    input('/review')
    enter()
    expect(transport.prompt).not.toHaveBeenCalled()
    await act(async () => { fireEvent.click(screen.getByText('/team:review')) })
    expect(transport.prompt).toHaveBeenCalledWith([{ type: 'text', text: '/team:review' }], expect.anything())
  })

  it('expands a pasted multiline argument without losing the native invocation', async () => {
    remote.mockResolvedValue([{ name: 'demo', invocation: '/tool:Demo' }])
    await read()
    render(<Composer />)
    input('/demo ')
    const pasted = 'one\ntwo\nthree\nfour'
    fireEvent.paste(screen.getByRole('textbox'), { clipboardData: { items: [], getData: () => pasted } })
    await act(async () => { enter() })
    expect(transport.prompt).toHaveBeenCalledWith([{ type: 'text', text: `/tool:Demo ${pasted}` }], expect.anything())
  })

  it('a hidden busy command cannot use Ctrl+Enter to cancel and send a raw prompt', async () => {
    select({ ...native, capabilities: { ...native.capabilities, followUp: false } })
    remote.mockResolvedValue([{ name: 'launch', aliases: ['go'] }])
    await read()
    set({ conn: 'busy' })
    render(<Composer />)
    for (const line of ['/launch', '/go now']) {
      input(line)
      enter(true)
      expect(screen.getByRole('textbox')).toHaveValue(line)
    }
    expect(transport.cancel).not.toHaveBeenCalled()
    expect(transport.prompt).not.toHaveBeenCalled()
  })

  it('queues both qualified names and Pi skills with native spelling on busy Enter and Ctrl+Enter, refusing slash steering on Ctrl+L', async () => {
    select({ ...native, id: 'pi' })
    remote.mockResolvedValue([
      { name: 'verify', source: 'skill', qualifiedName: 'one:verify' },
      { name: 'verify', source: 'skill', qualifiedName: 'two:verify' },
      { name: 'skill:检查', source: 'skill' },
    ])
    await read()
    set({ conn: 'busy', currentPromptId: 'running' })
    render(<Composer />)
    input('/ONE:verify --all')
    enter()
    input('/two:verify two')
    enter(true)
    input('/SKILL:检查 测试')
    await act(async () => { fireEvent.keyDown(screen.getByRole('textbox'), { key: 'l', ctrlKey: true }) })
    expect(screen.getByRole('textbox')).toHaveValue('/SKILL:检查 测试')
    expect(transport.prompt).toHaveBeenCalledTimes(2)
    enter()
    expect(usePromptQueue.getState().queue.map((row) => row.text)).toEqual(['/one:verify --all', '/two:verify two', '/skill:检查 测试'])
    expect(transport.cancel).not.toHaveBeenCalled()
    expect(transport.interject).not.toHaveBeenCalled()
    expect(transport.prompt).toHaveBeenCalledTimes(3)
  })

  it.each([
    ['/unknown xyz', '/unknown xyz'], [' /Deploy abc', ' /Deploy abc'], ['\\/Deploy abc', ' /Deploy abc'],
  ])('passes through %s as plain Pi text', async (line, expected) => {
    select({ ...native, id: 'pi' })
    remote.mockResolvedValue([{ name: 'deploy', invocation: '/another' }])
    await read()
    render(<Composer />)
    input(line)
    enter()
    await waitFor(() => expect(transport.prompt).toHaveBeenCalledWith([{ type: 'text', text: expected }], expect.anything()))
  })

  it.each(['custom', 'grok'])('reserves prompt names by declaration and rechecks dispatch after a grant change on %s', id => {
    const rows = [
      { name: 'Workflow', aliases: ['wf'] }, { name: 'repeat', invocation: '/LoOp' },
      { name: 'imagine', enabled: false }, { name: 'render', aliases: ['imagine-VIDEO', 'draw'] },
    ]
    select(runtimeInfo(id, { commands: true }))
    update(rows)
    const held = matchSlash('/wf')!.cmd
    expect(held.source).toBe('agent')
    expect(matchSlash('/loop')?.cmd.name).toBe('repeat')
    expect(matchSlash('/imagine')?.cmd.disabled).toBe(true)
    expect(matchSlash('/imagine-video')?.cmd.name).toBe('render')

    set({ runtimes: [runtimeInfo(id, { commands: true, reservedPromptCommands: true })] })
    held.run('stale')
    update(rows)
    expect(matchSlash('/draw')?.cmd.aliases).toEqual(['draw'])
    render(<Composer />)
    for (const line of ['/workflow run', '/wf run', '/repeat now', '/loop now', '/imagine', '/imagine-video']) {
      expect(matchSlash(line)).toBeNull()
      input(line)
      enter()
      expect(screen.getByRole('textbox')).toHaveValue(line)
    }
    expect(transport.prompt).not.toHaveBeenCalled()
  })

  it('keeps native commands visible when an unrelated provider uses the same names', () => {
    select(native)
    update([{ name: 'memory', aliases: ['mem'] }, { name: 'plan' }, { name: 'agents' }])
    const names = filterSlashCommands('/').map(({ cmd }) => cmd.name)
    expect(names).toEqual(expect.arrayContaining(['memory', 'plan', 'agents']))
    expect(matchSlash('/mem')?.cmd.source).toBe('agent')
    expect(matchSlash('/plan')?.cmd.source).toBe('agent')
    matchSlash('/agents')!.cmd.run('list')
    expect(transport.prompt).toHaveBeenCalledWith([{ type: 'text', text: '/agents list' }], expect.anything())
    expect(transport.providers.catalog.pluginsList).not.toHaveBeenCalled()
  })

  it('drops a selected provider command after a switch or permission change', () => {
    select(extension)
    const held = matchSlash('/workflow runs')!.cmd
    select(native)
    held.run('runs')
    expect(useUiStore.getState().overlay).toBeNull()
    select(extension)
    const launch = matchSlash('/workflow daily')!.cmd
    set({ runtimes: [runtimeInfo('grok', { commands: true, 'catalog.workflows': true })] })
    launch.run('daily')
    expect(transport.prompt).not.toHaveBeenCalled()
  })

  it('keeps declared extension names reserved independently of the blanket flag', () => {
    const rows = [
      { name: 'workflow', aliases: ['wf'] }, { name: 'loop' }, { name: 'imagine' }, { name: 'imagine-video' },
    ]
    select(runtimeInfo('grok', { commands: true, 'catalog.workflows': true, 'grok.loop': false }))
    update(rows)
    expect(matchSlash('/workflows')).toBeTruthy()
    expect(matchSlash('/workflow')).toBeNull()
    expect(matchSlash('/wf')).toBeNull()
    expect(matchSlash('/loop')).toBeNull()
    expect(matchSlash('/imagine')?.cmd.source).toBe('agent')

    select(runtimeInfo('grok', { commands: true, 'catalog.workflows.manage': true, 'grok.media': false }))
    update(rows)
    expect(matchSlash('/workflow')).toBeNull()
    expect(matchSlash('/imagine')).toBeNull()
    expect(matchSlash('/imagine-video')).toBeNull()
    expect(matchSlash('/loop')?.cmd.source).toBe('agent')

    select(runtimeInfo('grok', { commands: true, 'catalog.workflows': true, 'catalog.workflows.manage': true }))
    update(rows)
    expect(mergedSlashCommands().filter(cmd => cmd.name === 'workflow')).toHaveLength(1)
    expect(matchSlash('/workflow')?.cmd.suggestArgs).toBeTypeOf('function')
    expect(matchSlash('/wf')).toBeNull()
  })

  it('keeps native workflow execution distinct from registered Grok actions and literal text', async () => {
    remote.mockResolvedValue([{ name: 'workflow', source: 'workflow' }])
    await read()
    set({ conn: 'busy' })
    render(<Composer />)
    input('/workflow runs')
    enter()
    expect(useUiStore.getState().overlay).toBeNull()
    act(() => { select(extension); set({ conn: 'busy' }) })
    await act(async () => { await read() })
    input('/workflow runs')
    enter()
    expect(useUiStore.getState().overlay).toEqual({ kind: 'workflow-panel' })
    act(() => useUiStore.setState({ overlay: null }))
    for (const line of ['/workflow daily --effort high "A B"', '/loop 5m check   state', '\\/loop 5m literal']) {
      input(line)
      await act(async () => { enter() })
    }
    const calls = vi.mocked(transport.prompt).mock.calls.map(([blocks]) => blocks)
    expect(calls).toEqual([
      [{ type: 'text', text: '/workflow runs' }],
      [{ type: 'text', text: '/workflow daily --effort high "A B"' }],
      [{ type: 'text', text: '/loop 5m check   state' }],
      [{ type: 'text', text: '' }, { type: 'text', text: '/loop 5m literal' }],
    ])
  })

  it('waits for the first read and coalesces repeated Enter', async () => {
    const first = deferred()
    remote.mockReturnValueOnce(first.promise)
    render(<Composer />)
    input('/launch args')
    enter()
    enter()
    expect(transport.prompt).not.toHaveBeenCalled()
    await act(async () => { first.resolve([{ name: 'launch', invocation: '/tool:Launch' }]) })
    expect(transport.prompt).toHaveBeenCalledTimes(1)
    expect(transport.prompt).toHaveBeenCalledWith([{ type: 'text', text: '/tool:Launch args' }], expect.anything())
  })

  it('retries a failed read on reopening and caches a successful empty array', async () => {
    remote.mockRejectedValueOnce(new Error('network'))
    render(<Composer />)
    await act(async () => { input('/'); enter() })
    expect(screen.getByRole('textbox')).toHaveValue('/')
    expect(transport.prompt).not.toHaveBeenCalled()
    expect(remote).toHaveBeenCalledTimes(1)
    expect(catalog(get(), 'commands')?.error).toBe('network')
    input('')
    await act(async () => { input('/') })
    input('')
    input('/')
    expect(remote).toHaveBeenCalledTimes(2)
    expect(catalog(get(), 'commands')?.data).toEqual([])
  })

  it('waits for skill status before dispatching a live name, then accepts a later re-enable', async () => {
    select(extension)
    const skill = { name: 'Build', source: 'skill', qualifiedName: 'team:build' }
    update([skill])
    const first = deferred()
    remote.mockReturnValueOnce(first.promise)
    render(<Composer />)
    input('/build fast')
    enter()
    expect(transport.prompt).not.toHaveBeenCalled()
    await act(async () => { first.resolve([{ ...skill, name: 'build', enabled: false }]) })
    expect(matchSlash('/team:build')?.cmd.disabled).toBe(true)
    expect(screen.getByRole('textbox')).toHaveValue('/build fast')
    expect(transport.prompt).not.toHaveBeenCalled()
    act(() => update([skill]))
    await act(async () => { enter() })
    expect(transport.prompt).toHaveBeenCalledWith([{ type: 'text', text: '/Build fast' }], expect.anything())
    expect(remote).toHaveBeenCalledTimes(1)
  })
})

describe('catalog lifecycle', () => {
  it('retains live advertisements before and during reads and ignores replay or foreign targets', async () => {
    select(extension)
    update([{ name: 'early', source: 'skill', qualifiedName: 'team:early', argHint: 'env' }])
    expect(matchSlash('/early')?.cmd.argHint).toBe('env')
    expect(matchSlash('/team:early')?.cmd.source).toBe('skill')
    const first = deferred()
    remote.mockReturnValueOnce(first.promise)
    const result = read()
    expect(read()).toBe(result)
    update([{ name: 'late' }])
    first.resolve([{ name: 'old' }, { name: 'off', source: 'skill', enabled: false }])
    await result
    for (const extra of [{ sessionId: 'other' }, { hostId: 'other' }, { runtimeId: 'pi' }, { cwd: '/other' }]) update([], extra)
    runtime.historyReplayDepth++
    try { update([{ name: 'replay' }]) } finally { runtime.historyReplayDepth-- }
    expect(matchSlash('/late')).toBeTruthy()
    expect(matchSlash('/off')?.cmd.disabled).toBe(true)
    for (const token of ['early', 'old', 'replay']) expect(matchSlash(`/${token}`)).toBeNull()
    update([])
    expect(matchSlash('/late')).toBeNull()
    await read()
    expect(remote).toHaveBeenCalledTimes(1)
  })

  it.each(['host', 'cwd', 'runtime', 'session', 'reconnect', 'invalidate'])('drops stale replies after %s ABA', async (change) => {
    const first = deferred()
    remote.mockReturnValueOnce(first.promise).mockResolvedValueOnce([{ name: 'current' }])
    const previous = read()
    if (change === 'invalidate') invalidateCatalogs(set, 'commands')
    else if (change === 'reconnect') set({ workspaceEpoch: (get().workspaceEpoch ?? 0) + 1 })
    else {
      if (change === 'cwd') select(native, '/two')
      if (change === 'host') set({ hostId: 'other', selectedHostId: 'other', runtimeHost: 'other' })
      if (change === 'runtime') select(extension)
      if (change === 'session') set({ sessionId: 'other' })
      select()
    }
    await read()
    first.resolve([{ name: 'previous' }])
    await previous
    expect(matchSlash('/current')).toBeTruthy()
    expect(matchSlash('/previous')).toBeNull()
    const held = matchSlash('/current')!.cmd
    set({ cwd: '/two' })
    held.run('cannot run')
    expect(transport.prompt).not.toHaveBeenCalled()
    expect(matchSlash('/current')).toBeNull()
    expect(remote).toHaveBeenCalledTimes(2)
  })

  it('requires explicit discovery grants and checks shortcuts at dispatch', async () => {
    for (const caps of [{}, { commands: false }] as Record<string, boolean>[]) {
      select(runtimeInfo('grok', caps))
      expect(commandAccess(get()).discovery).toBe('none')
      expect(matchSlash('/workflows')).toBeNull()
      await read()
      expect(remote).not.toHaveBeenCalled()
    }
    expect(matchSlash('/prefs')).toBeTruthy()
    await read()
    expect(remote).not.toHaveBeenCalled()
    set({ runtimeHost: undefined })
    expect(commandAccess(get()).status).toBe('pending')
    set({ runtimeHost: 'another' })
    expect(commandAccess(get()).status).toBe('stale')
    select()
    get().openRewind()
    expect(useUiStore.getState().overlay).toMatchObject({ kind: 'branches', sessionId: sid, tab: 'list', scope: expect.any(String) })
    useUiStore.setState({ overlay: null })
    set({ guestIdentity: {} as never })
    get().openRewind()
    get().openExtensions('skills')
    await get().cycleMode()
    await read()
    expect(mergedSlashCommands()).toEqual([])
    expect(useUiStore.getState().overlay).toBeNull()
    expect(remote).not.toHaveBeenCalled()
  })

  it('keeps failed discovery and private reads independent from the plugin inventory', async () => {
    select(extension)
    remote.mockRejectedValueOnce(new Error('commands failed'))
    vi.mocked(transport.providers.catalog.skillsList).mockRejectedValueOnce(new Error('skills failed'))
    vi.mocked(transport.providers.catalog.hooksList).mockRejectedValueOnce(new Error('hooks failed'))
    vi.mocked(transport.providers.catalog.pluginsList).mockResolvedValue({ hooks: [], plugins: [], skills: [{ name: 'user-skill' }] })
    await Promise.all([read(), readCatalog(get, set, 'skills'), readCatalog(get, set, 'hooks')])
    expect(counts()).toEqual([1, 0, 1, 1, 0])
    expect(catalog(get(), 'skills')?.error).toBe('skills failed')
    expect(catalog(get(), 'hooks')?.error).toBe('hooks failed')
    expect(matchSlash('/user-skill')).toBeNull()
  })
})
