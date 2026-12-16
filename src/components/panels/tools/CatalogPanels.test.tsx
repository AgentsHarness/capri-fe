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
    connect(codex, { commands: true, 'codex.skills': true })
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
    expect(requests().map(req => req.path)).toEqual([SESSION_PATH.Commands, SESSION_PATH.CodexSkills])
    act(() => connect(codex, { commands: true }))
    await hit.cmd.run('stale')
    expect(send).toHaveBeenCalledTimes(2)
    expect(matchSlash('/skills')).toBeNull()
  })

  it('only toggles the selected registration, refreshes its state and keeps inactive entries out of the action', async () => {
    connect(codex, { 'codex.skills': true, 'codex.skills.manage': true })
    respond([one, two], { enabled: false }, [{ ...one, enabled: false }, two])
    render(<Panels />)
    open('skills')
    const buttons = await screen.findAllByRole('button', { name: '禁用' })
    fireEvent.click(buttons[0])
    await screen.findByRole('button', { name: '启用' })
    expect(screen.getAllByRole('button', { name: '使用' })).toHaveLength(1)
    expect(requests()).toEqual([
      { path: SESSION_PATH.CodexSkills, body: codex },
      { path: SESSION_PATH.CodexSkillToggle, body: { ...codex, name: one.name, id: one.id, enabled: false }, key: expect.any(String) },
      { path: SESSION_PATH.CodexSkills, body: codex },
    ])
  })

  it('rejects malformed Codex entries without offering a text fallback', async () => {
    connect(codex, { 'codex.skills': true })
    respond([{ ...one, id: undefined, path: '/private/SKILL.md' }])
    render(<Panels />)
    open('skills')
    await screen.findByText(/标识不完整/)
    expect(screen.queryByRole('button', { name: '使用' })).toBeNull()
    expect(screen.queryByText(/SKILL.md/)).toBeNull()
  })

  it('drops a pending skill invocation after switching DSH sessions', async () => {
    connect(dsh, { 'dsh.skills': true, commands: true })
    respond([{ name: 'audit', userInvocable: true }])
    let resolve!: (response: Response) => void
    http.mockImplementationOnce(() => new Promise<Response>(done => { resolve = done }))
    render(<Panels />)
    open('skills')
    await click('使用')
    await click('发送')
    expect(requests().at(-1)).toMatchObject({ path: SESSION_PATH.Commands, body: dsh })
    act(() => connect({ ...dsh, sessionId: 'another' }, { 'dsh.skills': true, commands: true }))
    await act(async () => resolve(Response.json({ ok: true, result: [{ name: 'audit', source: 'skill' }] })))
    expect(send).not.toHaveBeenCalled()
    expect(matchSlash('/audit')).toBeNull()
  })

  it('requires an exact user-invocable DSH command and protects colliding native controls', async () => {
    connect(dsh, { 'dsh.skills': true, commands: true })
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
  it.each([codex, dsh])('prefills resources on $runtimeId and keeps manual tools behind a second grant', async target => {
    const runtimeId = target.runtimeId
    connect(target, { [runtimeId + '.mcp']: true })
    respond([server], { contents: [{ text: 'hello from the fixture' }] })
    render(<Panels />)
    open('mcp')
    await click('填入模板 File')
    expect(screen.getByDisplayValue('fixture://file/{id}')).toBeVisible()
    await click('读取 Greeting')
    expect(screen.queryByText('old')).toBeNull()
    expect(screen.getByDisplayValue('fixture://hi')).toBeVisible()
    expect(screen.queryByRole('button', { name: '调用工具' })).toBeNull()
    expect(screen.queryByRole('button', { name: '添加服务器' })).toBeNull()
    await click('读取')
    await screen.findByText(/hello from the fixture/)
    expect(requests()).toEqual([
      { path: runtimeId === 'codex' ? SESSION_PATH.CodexMcp : SESSION_PATH.DSHMcp, body: target },
      { path: runtimeId === 'codex' ? SESSION_PATH.CodexMcpRead : SESSION_PATH.DSHMcpRead,
        body: { runtimeId, sessionId: target.sessionId, server: 'local', uri: 'fixture://hi' } },
    ])
  })

  it('calls the selected Codex MCP tool with JSON arguments only while idle', async () => {
    connect(codex, { 'codex.mcp': true, 'codex.mcp.call': true })
    respond([server], { content: [{ type: 'text', text: 'confirmed-local' }] })
    render(<Panels />)
    open('mcps')
    await click('展开 (1)')
    await click('调试')
    const args = screen.getByLabelText(/arguments/)
    fireEvent.change(args, { target: { value: '{"value":"local"}' } })
    act(() => useChatStore.setState({ modelWriting: 'session' }))
    expect(screen.getByRole('button', { name: '调用' })).toBeDisabled()
    act(() => useChatStore.setState({ modelWriting: undefined }))
    await click('调用')
    await screen.findByText(/confirmed-local/)
    expect(requests()[1]).toEqual({ path: SESSION_PATH.CodexMcpCall, key: expect.any(String), body: {
      sessionId: codex.sessionId, runtimeId: 'codex', server: 'local', tool: 'echo', args: { value: 'local' },
    } })
  })

  it('shows native hook and plugin status read-only, with independent grants', async () => {
    connect(codex, { 'codex.hooks': true, 'codex.plugins': true })
    respond({ hooks: [{ name: 'project/Stop', event: 'Stop', trustStatus: 'untrusted', handlerType: 'command' }] },
      [{ name: 'calendar', version: '1.2', enabled: true, description: 'Schedule meetings' }])
    render(<Panels />)
    open('hooks')
    await screen.findByText(/untrusted/)
    expect(screen.queryByRole('button', { name: '停用' })).toBeNull()
    await click('plugins')
    await screen.findByText('Schedule meetings')
    expect(requests().map(req => req.path)).toEqual([SESSION_PATH.CodexHooks, SESSION_PATH.CodexPlugins])
    expect(mergedSlashCommands().some(cmd => cmd.name === 'skills')).toBe(false)
  })

  it('shows distinct workflow runs with member state and scoped, read-only DSH agent details', async () => {
    connect(dsh, { 'dsh.workflows': true, 'dsh.agents': true })
    respond([
      { name: 'check', runId: 'r2', members: [{ label: 'reviewer', outcome: 'completed' }] },
      { name: 'check', runId: 'r1', members: [], status: 'aborted' },
    ], [{ name: 'fork', scope: 'delegation', enabled: true, toolName: 'subagent_fork' }])
    render(<Panels />)
    open('workflow')
    await screen.findByText('reviewer')
    expect(screen.getAllByText('check')).toHaveLength(2)
    expect(screen.getByText('completed')).toBeVisible()
    await click('关闭')
    open('agents')
    fireEvent.click(await screen.findByText('fork'))
    expect(screen.getByText(/subagent_fork/)).toBeVisible()
    expect(screen.queryByRole('button', { name: '设为默认' })).toBeNull()
    expect(requests().map(req => req.path)).toEqual([SESSION_PATH.DSHWorkflows, SESSION_PATH.DSHAgents])
    respond([])
    await act(async () => connect({ ...dsh, sessionId: 'second' }, { 'dsh.agents': true }))
    expect(screen.queryByText(/subagent_fork/)).toBeNull()
  })
})
