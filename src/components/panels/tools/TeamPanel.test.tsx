import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { TransportCore } from '../../../api/transport'
import { SESSION_PATH } from '../../../api/types/session.generated'
import type { DSHTeamTask } from '../../../api/types/session.payloads.generated'
import { matchSlash, mergedSlashCommands } from '../../../commands/registry'
import { useChatStore } from '../../../store/chat'
import { useUiStore } from '../../../store/ui'
import { connectedRuntime } from '../../../test/runtime'
import { RuntimePanels } from '../RuntimePanels'

const http = vi.hoisted(() => vi.fn<(url: string, init: RequestInit, opts?: { idempotencyKey?: string }) => Promise<Response>>())
vi.mock('../../../api/client', async () => {
  const { providerClients } = await import('../../../api/rpc/providers')
  return { transport: {
    onEvent: () => () => {},
    providers: providerClients({ url: (path: string) => path, fetch: http } as unknown as TransportCore),
  } }
})

const target = { sessionId: 'opaque', runtimeId: 'dsh', cwd: '/my folder' }
const capabilities = { 'dsh.team': true, 'dsh.team.manage': true, 'catalog.skills': true }
const pending: DSHTeamTask = {
  id: 't1', subject: 'Review', description: 'Read the diff', status: 'pending', ready: true, revision: 7, blockedBy: [],
}
const claimed = { ...pending, status: 'in_progress', ready: false, revision: 8, ownerName: 'Kai' }
const completed = { ...claimed, status: 'completed', revision: 9 }

function respond(result: unknown) {
  http.mockResolvedValueOnce(Response.json({ ok: true, result }))
}

function requests() {
  return http.mock.calls.map(([path, init, opts]) => ({
    path, body: JSON.parse(String(init.body)), key: opts?.idempotencyKey,
  }))
}

function open(command: string) {
  const hit = matchSlash(command)!
  render(<RuntimePanels mcpOpen={false} closeMcp={() => {}} />)
  act(() => { void hit.cmd.run(hit.args) })
}

async function click(name: string) {
  const button = await screen.findByRole('button', { name })
  await waitFor(() => expect(button).toBeEnabled())
  fireEvent.click(button)
}

beforeEach(() => {
  http.mockReset()
  useUiStore.setState({ overlay: null })
  useChatStore.setState({
    ...connectedRuntime('dsh', capabilities), ...target, sessions: [target],
    conn: 'ready', historyLoading: false, newSessionPending: false, selectedHostId: 'h', catalogs: {},
  })
})

describe('DSH command panels', () => {
  it('routes the skill catalog to DSH with the session directory and no editing operations', async () => {
    respond([{ name: 'review', scope: 'project', enabled: true, description: 'Review pull requests' }])
    expect(mergedSlashCommands().filter(cmd => cmd.name === 'skills')).toHaveLength(1)
    open('/skills')
    expect(await screen.findByText('review')).toBeVisible()
    expect(screen.getByText('Review pull requests')).toBeVisible()
    expect(screen.queryByRole('button', { name: '禁用' })).toBeNull()
    expect(requests()).toEqual([{ path: SESSION_PATH.CatalogSkills, body: target, key: undefined }])
  })

  it('requires the provider grant and a ready session, even for an already resolved command', async () => {
    const command = matchSlash('/team')!
    useChatStore.setState({ historyLoading: true })
    expect(matchSlash('/team')).toBeNull()
    expect(matchSlash('/skills')).toBeNull()
    await command.cmd.run('')
    expect(useUiStore.getState().overlay).toBeNull()
    useChatStore.setState({ ...connectedRuntime('dsh', { 'dsh.team.manage': true }), historyLoading: false })
    expect(matchSlash('/team')).toBeNull()
    useChatStore.setState({ ...connectedRuntime('other', { 'dsh.team': true, 'dsh.team.manage': true }), sessions: [{ ...target, runtimeId: 'other' }] })
    expect(matchSlash('/team')).toBeNull()
    expect(matchSlash('/skills')).toBeNull()
    expect(http).not.toHaveBeenCalled()
  })

  it('uses authoritative snapshots and sends each revision once across the full task lifecycle', async () => {
    respond({ enabled: false, tasks: [] })
    respond({ enabled: true, tasks: [] })
    respond({ enabled: true, tasks: [pending] })
    respond({ enabled: true, tasks: [claimed] })
    respond({ enabled: true, tasks: [completed] })
    respond({ enabled: true, tasks: [{ ...pending, revision: 10 }] })
    respond({ enabled: true, tasks: [{ ...claimed, revision: 11 }] })
    respond({ enabled: true, tasks: [{ ...pending, revision: 12 }] })
    respond({ enabled: false, tasks: [] })
    open('/team')
    await click('开启团队')
    const subject = await screen.findByRole('textbox', { name: '任务标题' })
    expect(screen.getByRole('button', { name: '创建任务' })).toBeDisabled()
    fireEvent.change(subject, { target: { value: ' Review ' } })
    fireEvent.change(screen.getByRole('textbox', { name: '任务描述' }), { target: { value: 'Read the diff' } })
    await click('创建任务')
    expect(await screen.findByText('Read the diff')).toBeVisible()
    expect(subject).toHaveValue('')
    await click('认领')
    expect(await screen.findByText('Kai')).toBeVisible()
    await click('完成')
    await click('重新打开')
    await click('认领')
    await click('释放')
    await click('关闭团队')
    expect(await screen.findByRole('button', { name: '开启团队' })).toBeEnabled()
    expect(screen.queryByRole('article')).toBeNull()
    const writes = requests().slice(1)
    expect(requests()[0]).toEqual({ path: SESSION_PATH.DSHTeam, body: target, key: undefined })
    expect(writes).toEqual([
      { action: 'enable' },
      { action: 'create', subject: 'Review', description: 'Read the diff' },
      { action: 'claim', taskId: 't1', expectedRevision: 7 },
      { action: 'complete', taskId: 't1', expectedRevision: 8 },
      { action: 'reopen', taskId: 't1', expectedRevision: 9 },
      { action: 'claim', taskId: 't1', expectedRevision: 10 },
      { action: 'release', taskId: 't1', expectedRevision: 11 },
      { action: 'disable' },
    ].map(change => ({ path: SESSION_PATH.DSHTeamUpdate, body: { ...target, ...change }, key: expect.any(String) })))
    expect(new Set(writes.map(request => request.key)).size).toBe(writes.length)
  })

  it('permits reads without a management grant and ignores a late response after switching sessions', async () => {
    useChatStore.setState(connectedRuntime('dsh', { 'dsh.team': true }))
    respond({ enabled: true, tasks: [{ ...pending, writeScopes: ['src'], writeScopeWarnings: ['Overlaps task-2'] }] })
    let finish!: (response: Response) => void
    http.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    open('/team')
    expect(await screen.findByText('Review')).toBeVisible()
    expect(screen.getByRole('note')).toHaveTextContent('Overlaps task-2')
    expect(screen.getByText('src')).toBeVisible()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('button', { name: '编辑' })).toBeNull()
    expect(screen.queryByRole('button', { name: '设置依赖' })).toBeNull()
    expect(screen.queryByRole('button', { name: '认领' })).toBeNull()
    await click('刷新')
    act(() => useChatStore.setState({ sessionId: 'next' }))
    await act(async () => finish(Response.json({ ok: true, result: { enabled: true, tasks: [claimed] } })))
    expect(useUiStore.getState().overlay).toBeNull()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(http).toHaveBeenCalledTimes(2)
  })

  it('prevents busy and blocked writes and refreshes after a revision conflict', async () => {
    useChatStore.setState({ conn: 'busy' })
    respond({ enabled: true, tasks: [pending, { ...pending, id: 't2', ready: false, subject: 'Ship', blockedBy: ['t1'] }] })
    http.mockResolvedValueOnce(Response.json({ ok: false, error: 'Revision changed' }, { status: 409 }))
    respond({ enabled: true, tasks: [claimed] })
    open('/team')
    const ready = within(await screen.findByRole('article', { name: 'Review' })).getByRole('button', { name: '认领' })
    expect(ready).toBeDisabled()
    act(() => useChatStore.setState({ conn: 'ready' }))
    const blocked = within(screen.getByRole('article', { name: 'Ship' })).getByRole('button', { name: '认领' })
    expect(blocked).toBeDisabled()
    expect(ready).toBeEnabled()
    fireEvent.click(ready)
    expect(await screen.findByRole('alert')).toHaveTextContent('Revision changed')
    expect(await screen.findByText('Kai')).toBeVisible()
    expect(requests().map(request => request.path)).toEqual([
      SESSION_PATH.DSHTeam, SESSION_PATH.DSHTeamUpdate, SESSION_PATH.DSHTeam,
    ])
  })

  it('preserves the draft and request identity when the creation reply is lost', async () => {
    respond({ enabled: true, tasks: [] })
    http.mockRejectedValueOnce(new TypeError('lost'))
    respond({ enabled: true, tasks: [] })
    respond({ enabled: true, tasks: [pending] })
    open('/team')
    const subject = await screen.findByRole('textbox', { name: '任务标题' })
    fireEvent.change(subject, { target: { value: 'Review' } })
    await click('创建任务')
    expect(await screen.findByRole('alert')).toHaveTextContent('lost')
    expect(subject).toHaveValue('Review')
    await click('创建任务')
    expect(await screen.findByRole('article', { name: 'Review' })).toBeVisible()
    expect(requests()[1].key).toBeTruthy()
    expect(requests()[1]).toEqual(requests()[3])
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(useUiStore.getState().overlay).toBeNull()
  })

  it('creates a blocked task with distinct multiline paths and shows the native warnings on its own row', async () => {
    const writeScopes = ['src/my folder', 'docs/a,b.md']
    const ship = {
      ...pending, id: 't2', subject: 'Ship', description: 'Deploy', ready: false, blockedBy: ['t1'], writeScopes,
      writeScopeWarnings: ['src/my folder overlaps t1', 'docs/a,b.md overlaps t3'],
    }
    respond({ enabled: true, tasks: [claimed] })
    respond({ enabled: true, tasks: [claimed, ship] })
    open('/team')
    const form = within(await screen.findByRole('form', { name: '创建任务' }))
    fireEvent.change(form.getByLabelText('任务标题'), { target: { value: 'Ship' } })
    fireEvent.change(form.getByLabelText('任务描述'), { target: { value: 'Deploy' } })
    fireEvent.click(form.getByText('写入范围与依赖'))
    const scopes = form.getByRole('textbox', { name: '写入范围' })
    fireEvent.change(scopes, { target: { value: '  src/my folder\n\n docs/a,b.md \nsrc/my folder' } })
    fireEvent.click(form.getByRole('checkbox', { name: /t1.*Review/ }))
    await click('创建任务')
    const row = within(await screen.findByRole('article', { name: 'Ship' }))
    expect(row.getByRole('button', { name: '认领' })).toBeDisabled()
    const warning = row.getByRole('note')
    for (const message of ship.writeScopeWarnings) expect(warning).toHaveTextContent(message)
    expect(within(screen.getByRole('article', { name: 'Review' })).queryByRole('note')).toBeNull()
    expect(scopes).toHaveValue('')
    expect(form.getByRole('checkbox', { name: /t1.*Review/ })).not.toBeChecked()
    expect(requests()[1].body).toEqual({ ...target, action: 'create', subject: 'Ship', description: 'Deploy', writeScopes, blockedBy: ['t1'] })
  })

  it('edits a claimed task with its original revision, clearing scopes and defaulting a blank description to the new title', async () => {
    respond({ enabled: true, tasks: [{ ...claimed, writeScopes: ['lib/a', 'lib/b'] }] })
    respond({ enabled: true, tasks: [{ ...claimed, subject: 'Recheck', description: 'Recheck', revision: 9 }] })
    open('/team')
    await click('编辑')
    const editor = screen.getByRole('form', { name: '编辑任务' })
    const form = within(editor)
    const title = form.getByLabelText('任务标题')
    const scopes = form.getByLabelText('写入范围')
    expect(title).toHaveValue('Review')
    expect(scopes).toHaveValue('lib/a\nlib/b')
    fireEvent.change(title, { target: { value: '   ' } })
    const save = form.getByRole('button', { name: '保存修改' })
    expect(save).toBeDisabled()
    fireEvent.change(title, { target: { value: '  Recheck ' } })
    fireEvent.change(scopes, { target: { value: '' } })
    fireEvent.change(form.getByLabelText('任务描述'), { target: { value: ' ' } })
    act(() => useChatStore.setState({ conn: 'busy' }))
    expect(save).toBeDisabled()
    fireEvent.submit(editor)
    expect(http).toHaveBeenCalledTimes(1)
    act(() => useChatStore.setState({ conn: 'ready' }))
    fireEvent.click(save)
    expect(await screen.findByRole('article', { name: 'Recheck' })).toBeVisible()
    expect(editor).not.toBeInTheDocument()
    expect(requests()[1].body).toEqual({
      ...target, action: 'edit', taskId: 't1', expectedRevision: 8, subject: 'Recheck', description: 'Recheck', writeScopes: [],
    })
  })

  it('sets and clears prerequisites by ID, excluding self and deleted tasks and allowing removal of missing links', async () => {
    const ship = { ...pending, id: 't3', subject: 'Ship', revision: 1, ready: false, blockedBy: ['gone'] }
    const others = [pending, { ...pending, id: 't2', subject: 'Test' }, { ...pending, id: 't4', status: 'deleted', subject: 'Deleted' }]
    respond({ enabled: true, tasks: [ship, ...others] })
    respond({ enabled: true, tasks: [{ ...ship, revision: 2, blockedBy: ['t1', 't2'] }, ...others] })
    respond({ enabled: true, tasks: [{ ...ship, revision: 3, ready: true, blockedBy: [] }, ...others] })
    open('/team')
    const row = within(await screen.findByRole('article', { name: 'Ship' }))
    fireEvent.click(row.getByRole('button', { name: '设置依赖' }))
    expect(row.getByRole('button', { name: '保存依赖' })).toBeDisabled()
    expect(row.queryByRole('checkbox', { name: /Ship|Deleted/ })).toBeNull()
    const missing = row.getByRole('checkbox', { name: /gone/ })
    expect(missing).toBeChecked()
    fireEvent.click(missing)
    fireEvent.click(row.getByRole('checkbox', { name: /Review/ }))
    fireEvent.click(row.getByRole('checkbox', { name: /Test/ }))
    await click('保存依赖')
    expect(await row.findByRole('button', { name: '认领' })).toBeDisabled()
    fireEvent.click(row.getByRole('button', { name: '设置依赖' }))
    const selected = row.getAllByRole('checkbox', { checked: true })
    expect(selected).toHaveLength(2)
    for (const checkbox of selected) fireEvent.click(checkbox)
    await click('保存依赖')
    expect(await row.findByRole('button', { name: '认领' })).toBeEnabled()
    expect(requests().slice(1).map(r => r.body)).toEqual([
      { ...target, action: 'set_dependencies', taskId: 't3', expectedRevision: 1, blockedBy: ['t1', 't2'] },
      { ...target, action: 'set_dependencies', taskId: 't3', expectedRevision: 2, blockedBy: [] },
    ])
  })

  it('keeps a conflicting edit visible but never applies the old draft to a refreshed revision', async () => {
    respond({ enabled: true, tasks: [pending] })
    http.mockResolvedValueOnce(Response.json({ ok: false, error: 'Revision changed' }, { status: 409 }))
    respond({ enabled: true, tasks: [{ ...completed, subject: 'Reviewed remotely' }] })
    respond({ enabled: true, tasks: [{ ...completed, subject: 'Verified', revision: 10 }] })
    open('/team')
    await click('编辑')
    const form = screen.getByRole('form', { name: '编辑任务' })
    const title = within(form).getByLabelText('任务标题')
    fireEvent.change(title, { target: { value: 'Local draft' } })
    await click('保存修改')
    expect(await screen.findByRole('article', { name: 'Reviewed remotely' })).toBeVisible()
    expect(title).toHaveValue('Local draft')
    expect(within(form).getByRole('button', { name: '保存修改' })).toBeDisabled()
    fireEvent.submit(form)
    expect(http).toHaveBeenCalledTimes(3)
    await click('取消')
    await click('编辑')
    const next = within(screen.getByRole('form', { name: '编辑任务' }))
    expect(next.getByLabelText('任务标题')).toHaveValue('Reviewed remotely')
    fireEvent.change(next.getByLabelText('任务标题'), { target: { value: 'Verified' } })
    fireEvent.change(next.getByLabelText('写入范围'), { target: { value: 'scope' } })
    await click('保存修改')
    expect(await screen.findByRole('article', { name: 'Verified' })).toBeVisible()
    expect(requests()[3].body).toEqual({
      ...target, action: 'edit', taskId: 't1', expectedRevision: 9, subject: 'Verified', description: 'Read the diff', writeScopes: ['scope'],
    })
    expect(requests()[3].key).not.toEqual(requests()[1].key)
  })

  it('keeps dependency edits locked until a failed reconciliation succeeds and reuses the retry key', async () => {
    const ship = { ...pending, id: 't2', subject: 'Ship' }
    respond({ enabled: true, tasks: [pending, ship] })
    http.mockRejectedValueOnce(new TypeError('reply lost')).mockRejectedValueOnce(new TypeError('offline'))
    respond({ enabled: true, tasks: [pending, ship] })
    respond({ enabled: true, tasks: [pending, { ...ship, revision: 8, ready: false, blockedBy: ['t1'] }] })
    open('/team')
    const row = within(await screen.findByRole('article', { name: 'Ship' }))
    fireEvent.click(row.getByRole('button', { name: '设置依赖' }))
    fireEvent.click(row.getByRole('checkbox', { name: /Review/ }))
    await click('保存依赖')
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('offline'))
    expect(row.getByRole('checkbox', { name: /Review/ })).toBeChecked()
    expect(row.getByRole('button', { name: '保存依赖' })).toBeDisabled()
    await click('刷新')
    await click('保存依赖')
    expect(await row.findByRole('button', { name: '认领' })).toBeDisabled()
    expect(requests()[1].key).toBeTruthy()
    expect(requests()[4]).toEqual(requests()[1])
  })

  it.each([{ writeScopes: [42] }, { writeScopeWarnings: 'not an array' }, { blockedBy: [null] }])(
    'rejects malformed task metadata before offering writes: %o', async fields => {
      respond({ enabled: true, tasks: [{ ...pending, ...fields }] })
      open('/team')
      expect(await screen.findByRole('alert')).toBeVisible()
      expect(screen.queryByRole('article')).toBeNull()
      expect(http).toHaveBeenCalledTimes(1)
    },
  )

  it.each([0, Number.MAX_SAFE_INTEGER + 1])('rejects revision %s instead of allowing an unversioned write', async revision => {
    respond({ enabled: true, tasks: [{ ...pending, revision }] })
    respond({ enabled: true, tasks: [pending] })
    open('/team')
    expect(await screen.findByRole('alert')).toBeVisible()
    expect(screen.queryByRole('button', { name: '认领' })).toBeNull()
    await click('刷新')
    expect(await screen.findByRole('button', { name: '认领' })).toBeEnabled()
    expect(requests().map(request => request.path)).toEqual([SESSION_PATH.DSHTeam, SESSION_PATH.DSHTeam])
  })
})
