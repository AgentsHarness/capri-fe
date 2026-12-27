import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TransportCore } from '../../../api/transport'
import { SESSION_PATH } from '../../../api/types/session.generated'
import { matchSlash, mergedSlashCommands } from '../../../commands/registry'
import { useChatStore } from '../../../store/chat'
import { readCatalog } from '../../../store/chat/commandCatalog'
import { useUiStore } from '../../../store/ui'
import { connectedRuntime } from '../../../test/runtime'
import { RuntimePanels } from '../RuntimePanels'
import { useMcpPanel } from '../useMcpPanel'

const http = vi.hoisted(() => vi.fn<(url: string, init: RequestInit, opts?: { idempotencyKey?: string }) => Promise<Response>>())
vi.mock('../../../api/client', async () => {
  const { providerClients } = await import('../../../api/rpc/providers')
  const { runtimesRpc } = await import('../../../api/rpc/runtimes')
  const core = { url: (path: string) => path, fetch: http } as unknown as TransportCore
  return { transport: {
    onEvent: () => () => {}, providers: providerClients(core), runtimeCommands: runtimesRpc.runtimeCommands.bind(core),
  } }
})

const send = vi.fn(async () => {})
const codex = { sessionId: 'opaque', runtimeId: 'codex', cwd: '/a b' }
const dsh = { ...codex, runtimeId: 'dsh' }
const one = { name: 'audit', id: '1'.repeat(32), enabled: true, source: 'skill', scope: 'repo', qualifiedName: 'skill:audit:11111111' }
const two = { ...one, id: '2'.repeat(32), scope: 'user', qualifiedName: 'skill:audit:22222222' }
const server = {
  name: 'local', status: 'connected', tools: [{ name: 'echo', inputSchema: { type: 'object' } }],
  resources: [{ name: 'Greeting', uri: 'fixture://hi' }],
  resourceTemplates: [{ name: 'File', uriTemplate: 'fixture://file/{id}' }],
}

function connect(target: typeof codex, capabilities: Record<string, boolean>) {
  useChatStore.setState({
    ...connectedRuntime(target.runtimeId, capabilities), ...target, sessions: [target], send,
    conn: 'ready', historyLoading: false, newSessionPending: false, selectedHostId: 'h', catalogs: {},
    mcpServers: [{ name: 'old', status: 'closed' }], compaction: undefined,
  })
}

function respond(...results: unknown[]) {
  for (const result of results) http.mockResolvedValueOnce(Response.json({ ok: true, result }))
}

function requests() {
  return http.mock.calls.map(([path, init, opts]) => ({
    path, body: JSON.parse(String(init.body)), key: opts?.idempotencyKey,
  }))
}

function Panels() {
  return <RuntimePanels {...useMcpPanel()} />
}

function open(name: string) {
  const hit = matchSlash('/' + name)!
  act(() => { void hit.cmd.run(hit.args) })
}

async function click(name: string) {
  fireEvent.click(await screen.findByRole('button', { name }))
}

beforeEach(() => {
  http.mockReset()
  send.mockClear()
  useUiStore.setState({ overlay: null })
})

describe('native skill invocation', () => {
  it('uses an opaque selection for duplicate names and preserves arguments and attachments on the slash path', async () => {
    connect(codex, { commands: true, 'catalog.skills': true, skillBlockInput: true })
    respond([one, two], [one, two])
    await readCatalog(useChatStore.getState, useChatStore.setState, 'commands')
    expect(matchSlash('/audit')).toBeNull()
    const image = { type: 'image' as const, mimeType: 'image/png', data: 'a' }
    const hit = matchSlash('/skill:audit:22222222 draft')!
    await hit.cmd.run(hit.args, [image])
    const blocks = [{ type: 'text', text: '$audit draft' }, { type: 'skill', name: 'audit', id: two.id }]
    expect(send).toHaveBeenCalledWith('$audit draft', [...blocks, image])
    render(<Panels />)
    open('skills')
    const triggers = await screen.findAllByRole('button', { name: '使用' })
    expect(screen.queryByRole('button', { name: '禁用' })).toBeNull()
    fireEvent.click(triggers[1])
    fireEvent.change(screen.getByRole('textbox'), { target: { value: ' draft ' } })
    await click('发送')
    expect(send).toHaveBeenLastCalledWith('$audit draft', blocks)
    expect(useUiStore.getState().overlay).toBeNull()
    expect(requests().map(req => req.path)).toEqual([SESSION_PATH.Commands, SESSION_PATH.CatalogSkills])
    act(() => connect(codex, { commands: true }))
    await hit.cmd.run('stale')
    expect(send).toHaveBeenCalledTimes(2)
    expect(matchSlash('/skills')).toBeNull()
  })

  it('only toggles the selected registration, refreshes its state and keeps inactive entries out of the action', async () => {
    connect(codex, { 'catalog.skills': true, 'catalog.skills.manage': true, skillBlockInput: true })
    respond([one, two], { enabled: false }, [{ ...one, enabled: false }, two])
    render(<Panels />)
    open('skills')
    const buttons = await screen.findAllByRole('button', { name: '禁用' })
    fireEvent.click(buttons[0])
    await screen.findByRole('button', { name: '启用' })
    expect(screen.getAllByRole('button', { name: '使用' })).toHaveLength(1)
    expect(requests()).toEqual([
      { path: SESSION_PATH.CatalogSkills, body: codex },
      { path: SESSION_PATH.CatalogSkillsManage, body: { ...codex, name: one.name, id: one.id, enabled: false }, key: expect.any(String) },
      { path: SESSION_PATH.CatalogSkills, body: codex },
    ])
  })

  it('rejects malformed Codex entries without offering a text fallback', async () => {
    connect(codex, { 'catalog.skills': true, skillBlockInput: true })
    respond([{ ...one, id: undefined, path: '/private/SKILL.md' }])
    render(<Panels />)
    open('skills')
    await screen.findByText(/标识不完整/)
    expect(screen.queryByRole('button', { name: '使用' })).toBeNull()
    expect(screen.queryByText(/SKILL.md/)).toBeNull()
  })

  it('drops a pending skill invocation after switching DSH sessions', async () => {
    connect(dsh, { 'catalog.skills': true, commands: true })
    respond([{ name: 'audit', userInvocable: true }])
    let resolve!: (response: Response) => void
    http.mockImplementationOnce(() => new Promise<Response>(done => { resolve = done }))
    render(<Panels />)
    open('skills')
    await click('使用')
    await click('发送')
    expect(requests().at(-1)).toMatchObject({ path: SESSION_PATH.Commands, body: dsh })
    act(() => connect({ ...dsh, sessionId: 'another' }, { 'catalog.skills': true, commands: true }))
    await act(async () => resolve(Response.json({ ok: true, result: [{ name: 'audit', source: 'skill' }] })))
    expect(send).not.toHaveBeenCalled()
    expect(matchSlash('/audit')).toBeNull()
  })

  it('requires an exact user-invocable DSH command and protects colliding native controls', async () => {
    connect(dsh, { 'catalog.skills': true, commands: true })
    respond([
      { name: 'audit', userInvocable: true }, { name: 'goal', userInvocable: true }, { name: 'private', userInvocable: false },
    ], [{ name: 'audit', source: 'skill' }, { name: 'goal', source: 'runtime' }, { name: 'goal', source: 'skill' }])
    render(<Panels />)
    open('skills')
    const buttons = await screen.findAllByRole('button', { name: '使用' })
    expect(buttons).toHaveLength(2)
    fireEvent.click(buttons[1])
    await click('发送')
    await screen.findByRole('alert')
    expect(send).not.toHaveBeenCalled()
    await click('收起')
    await clickFirstSkill()
    await click('发送')
    await waitFor(() => expect(send).toHaveBeenCalledWith('/audit'))
    expect(requests().map(req => req.body)).toEqual([dsh, dsh])
  })
})

async function clickFirstSkill() {
  const triggers = await screen.findAllByRole('button', { name: '使用' })
  fireEvent.click(triggers[0])
}

describe('session catalogs', () => {
  it('keeps Grok tool metadata but drops launch configuration from the visible catalog', async () => {
    connect({ ...codex, runtimeId: 'grok' }, { catalogRuntimeScoped: true, 'catalog.mcp': true, 'catalog.mcp.manage': true, 'catalog.mcp.toggleTool': true })
    respond([
      { name: 'fs', env: { EXAMPLE: 'value' }, command: 'node', args: ['server.js'],
        status: 'ready', tools: [{ name: 'read', inputSchema: { type: 'object' } }] },
      { name: 'other', tools: [{ name: 'lookup' }] },
    ])
    render(<Panels />)
    open('mcps')
    await click('read')
    expect(screen.getByText('lookup')).toBeVisible()
    const [files] = useChatStore.getState().mcpServers
    expect(files.tools?.[0].inputSchema).toEqual({ type: 'object' })
    expect(files).not.toHaveProperty('env')
    expect(files).not.toHaveProperty('command')
    expect(files).not.toHaveProperty('args')
    expect(http.mock.calls.map(([path]) => path)).toEqual([SESSION_PATH.CatalogMcp])
  })

  it('toggles Grok tools and servers independently and reloads the resulting list', async () => {
    connect({ ...codex, runtimeId: 'grok' }, { catalogRuntimeScoped: true, 'catalog.mcp': true, 'catalog.mcp.manage': true, 'catalog.mcp.toggleTool': true })
    respond(
      [server],
      { ok: true },
      [{ ...server, tools: [{ name: 'echo', enabled: false }] }],
      { ok: true },
      [{ ...server, enabled: false }],
    )
    render(<Panels />)
    open('mcps')
    await click('echo')
    const tool = screen.getByRole('switch', { name: '工具 echo' })
    fireEvent.click(tool)
    await waitFor(() => expect(tool).toHaveAttribute('aria-checked', 'false'))
    const service = screen.getByRole('switch', { name: '服务器 local' })
    expect(service).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(service)
    await waitFor(() => expect(service).toHaveAttribute('aria-checked', 'false'))
    expect(screen.queryByRole('switch', { name: '工具 echo' })).toBeNull()
    expect(requests().filter(r => r.path === SESSION_PATH.CatalogMcpManage)).toEqual([
      { path: SESSION_PATH.CatalogMcpManage, body: { action: 'toggleTool', name: 'local', tool: 'echo', enabled: false, sessionId: 'opaque', cwd: '/a b', runtimeId: 'grok' }, key: expect.any(String) },
      { path: SESSION_PATH.CatalogMcpManage, body: { action: 'toggle', name: 'local', enabled: false, sessionId: 'opaque', cwd: '/a b', runtimeId: 'grok' }, key: expect.any(String) },
    ])
  })

  it.each([codex, dsh])('enables a disabled server only when $runtimeId is idle', async target => {
    const runtime = target.runtimeId
    connect(target, { 'catalog.mcp': true, 'catalog.mcp.manage': true, ...(runtime === 'codex' ? { 'catalog.mcp.toggleTool': true } : {}) })
    respond([{ ...server, status: 'disabled' }], {}, [server])
    render(<Panels />)
    open('mcps')
    const service = await screen.findByRole('switch', { name: '服务器 local' })
    expect(service).toHaveAttribute('aria-checked', 'false')
    act(() => useChatStore.setState({ modelWriting: 'session' }))
    expect(service).toBeDisabled()
    act(() => useChatStore.setState({ modelWriting: undefined }))
    fireEvent.click(service)
    await waitFor(() => expect(service).toHaveAttribute('aria-checked', 'true'))
    expect(requests()[1]).toEqual({
      path: SESSION_PATH.CatalogMcpManage,
      body: { ...target, action: 'toggle', name: 'local', enabled: true }, key: expect.any(String),
    })
    await click('echo')
    expect(!!screen.queryByRole('switch', { name: '工具 echo' })).toBe(runtime === 'codex')
  })

  it.each([codex, dsh, { ...codex, runtimeId: 'pi' }])('only reads the catalog when inspecting tools and resources on $runtimeId', async target => {
    connect(target, { 'catalog.mcp': true })
    respond([server])
    render(<Panels />)
    open('mcps')
    await click('echo')
    expect(screen.queryByRole('switch')).toBeNull()
    fireEvent.click(screen.getByText('参数定义'))
    expect(screen.getByText(/"type": "object"/)).toBeVisible()
    const search = screen.getByRole('searchbox')
    fireEvent.change(search, { target: { value: 'fixture://file' } })
    expect(screen.getByText('fixture://file/{id}')).toBeVisible()
    expect(screen.queryByText('fixture://hi')).toBeNull()
    expect(screen.queryByText('old')).toBeNull()
    fireEvent.change(search, { target: { value: 'Greeting' } })
    expect(screen.getByText('fixture://hi')).toBeVisible()
    expect(requests()).toEqual([{ path: SESSION_PATH.CatalogMcp, body: target }])
  })

  it('shows native hook and plugin status read-only, with independent grants', async () => {
    connect(codex, { 'catalog.hooks': true, 'catalog.plugins': true })
    respond({ hooks: [{ name: 'project/Stop', event: 'Stop', trustStatus: 'untrusted', handlerType: 'command' }] },
      [{ name: 'calendar', version: '1.2', enabled: true, description: 'Schedule meetings' }])
    render(<Panels />)
    open('hooks')
    await screen.findByText(/untrusted/)
    expect(screen.queryByRole('button', { name: '停用' })).toBeNull()
    await click('plugins')
    await screen.findByText('Schedule meetings')
    expect(requests().map(req => req.path)).toEqual([SESSION_PATH.CatalogHooks, SESSION_PATH.CatalogPlugins])
    expect(mergedSlashCommands().some(cmd => cmd.name === 'skills')).toBe(false)
  })

  it('shows distinct workflow runs with member state and scoped, read-only DSH agent details', async () => {
    connect(dsh, { 'catalog.workflows': true, 'catalog.agents': true })
    respond([
      { name: 'check', runId: 'r2', members: [{ label: 'reviewer', outcome: 'completed' }] },
      { name: 'check', runId: 'r1', status: 'aborted' },
    ], [{ name: 'fork', scope: 'delegation', enabled: true, toolName: 'subagent_fork' }])
    render(<Panels />)
    open('workflows')
    await screen.findByText('reviewer')
    expect(screen.getAllByText('check')).toHaveLength(2)
    expect(screen.getByText('completed')).toBeVisible()
    await click('关闭')
    open('agents')
    fireEvent.click(await screen.findByText('fork'))
    expect(screen.getByText(/subagent_fork/)).toBeVisible()
    expect(screen.queryByRole('button', { name: '设为默认' })).toBeNull()
    expect(requests().map(req => req.path)).toEqual([SESSION_PATH.CatalogWorkflows, SESSION_PATH.CatalogAgents])
    respond([])
    await act(async () => connect({ ...dsh, sessionId: 'second' }, { 'catalog.agents': true }))
    expect(screen.queryByText(/subagent_fork/)).toBeNull()
  })
})
