import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { TransportCore } from '../../../api/transport'
import { SESSION_PATH } from '../../../api/types/session.generated'
import { useChatStore } from '../../../store/chat'
import { openNative } from '../../../store/chat/native'
import { useUiStore } from '../../../store/ui'
import { connectedRuntime } from '../../../test/runtime'
import { Composer } from '../../composer/Composer'
import { Markdown } from '../../ui/Markdown'
import { RuntimePanels } from '../RuntimePanels'

const { fetch } = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('../../../api/client', async () => {
  const { providerClients } = await import('../../../api/rpc/providers')
  const core = { url: (path: string) => path, fetch } as unknown as TransportCore
  return { transport: { onEvent: vi.fn(), providers: providerClients(core), prefsOrigin: () => '',
    getConnectionMode: () => 'local', lastLiveEventAt: () => undefined } }
})

afterEach(() => {
  vi.unstubAllGlobals()
  fetch.mockReset()
})

it('keeps the realtime transcript when a successful stop releases the native stream immediately', async () => {
  vi.stubGlobal('confirm', () => true)
  const target = { sessionId: 's', cwd: '/work', runtimeId: 'codex' }
  useChatStore.setState({ ...connectedRuntime('codex', { 'codex.realtime': true, 'codex.realtime.manage': true }),
    ...target, conn: 'ready', selectedHostId: 'h', sessions: [target], guestIdentity: undefined,
    historyLoading: false, newSessionPending: false, entries: [] })
  const handle = { kind: 'realtime', streamId: 'recording' }
  const requests: string[] = []
  fetch.mockImplementation(async (_url: string, init: RequestInit) => {
    const { action } = JSON.parse(String(init.body))
    if (requests.includes('stop')) return Response.json({ ok: false, error: 'expired' }, { status: 404 })
    requests.push(action)
    if (action === 'start') return Response.json({ ok: true, result: handle })
    if (action === 'stop') return Response.json({ ok: true, result: {} })
    return Response.json({ ok: true, result: { ...handle, active: true, sequence: 1, events: [
      { seq: 1, event: 'transcript/done', data: { role: 'assistant', text: 'audio received' } },
    ] } })
  })
  render(<RuntimePanels mcpOpen={false} closeMcp={vi.fn()} />)
  act(() => openNative('实时对话'))
  fireEvent.click(screen.getByRole('button', { name: '开始实时会话' }))
  await screen.findByRole('log')
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: '结束实时会话' })) })
  expect(requests.at(-1)).toBe('stop')
  expect(screen.queryByRole('alert')).toBeNull()
  expect(screen.queryByRole('button', { name: '开启麦克风' })).toBeNull()
  expect(screen.getByRole('log').textContent).toContain('audio received')
  act(() => useUiStore.getState().closeOverlay())
})

it('matches recommendation content against the active DSH session before prefilling a decision', async () => {
  const target = { sessionId: 'current', cwd: '/work', runtimeId: 'dsh' }
  useChatStore.setState({ ...connectedRuntime('dsh', { 'dsh.plugins': true, 'dsh.plugins.manage': true }), ...target,
    conn: 'ready', selectedHostId: 'h', workspace: { version: 1, mkdir: true }, sessions: [target],
    guestIdentity: undefined, historyLoading: false, newSessionPending: false })
  const card = { action: 'enable_official_plugin', title: 'Search', brief: 'Find sessions', details: { name: 'search' } }
  const source = '~~~action-card\n' + JSON.stringify({ ...card, cardId: 'model-supplied' }) + '\n~~~'
  const other = { ...card, cardId: 'model-supplied', details: { name: 'other' } }
  const actual = { ...card, cardId: 'from-session' }
  fetch.mockResolvedValueOnce(Response.json({ ok: true, result: [other, actual] }))
  render(<><Markdown source={source} actionCards /><RuntimePanels mcpOpen={false} closeMcp={vi.fn()} /></>)
  expect(fetch).not.toHaveBeenCalled()
  fireEvent.click(screen.getByRole('button', { name: '处理推荐卡' }))
  expect(await screen.findByDisplayValue(actual.cardId)).toBeTruthy()
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(fetch.mock.calls[0][0]).toBe(SESSION_PATH.DSHPluginsInspect)
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ ...target, action: 'cards' })
  act(() => { useUiStore.getState().closeOverlay('native') })
  fetch.mockResolvedValueOnce(Response.json({ ok: true, result: [actual, { ...card, cardId: 'duplicate' }] }))
  fireEvent.click(screen.getByRole('button', { name: '处理推荐卡' }))
  expect(await screen.findByRole('alert')).toBeTruthy()
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(fetch).toHaveBeenCalledTimes(2)
})

it('selects a DSH destination from the native catalog and waits for explicit submission', async () => {
  const target = { sessionId: 'public-id', cwd: '/work', runtimeId: 'dsh' }
  useChatStore.setState({ ...connectedRuntime('dsh', { 'dsh.workspace': true, 'dsh.workspace.manage': true }),
    ...target, conn: 'ready', selectedHostId: 'h', workspace: { version: 1, mkdir: true },
    sessions: [target], guestIdentity: undefined, historyLoading: false, newSessionPending: false, entries: [] })
  fetch.mockResolvedValueOnce(Response.json({ ok: true, result: { offset: 0, total: 1,
    items: [{ id: 'native-receiver', cwd: '/other', title: 'Review draft' }] } }))
  render(<RuntimePanels mcpOpen={false} closeMcp={vi.fn()} />)
  act(() => openNative('工作区', { action: 'relay', draft: { text: 'carry this' } }))
  fireEvent.click(screen.getByRole('button', { name: '从会话列表选择' }))
  const row = await screen.findByRole('button', { name: /Review draft/ })
  expect(fetch.mock.calls[0][0]).toBe(SESSION_PATH.DSHWorkspace)
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({ ...target, action: 'sessions', scope: 'other', offset: 0 })
  fireEvent.click(row)
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(screen.getByDisplayValue('native-receiver')).toBeTruthy()
  fetch.mockResolvedValueOnce(Response.json({ ok: true, result: { isError: false } }))
  const { refreshSessionLists } = useChatStore.getState()
  useChatStore.setState({ refreshSessionLists: vi.fn(async () => undefined) })
  try {
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '向其他会话发送消息' })) })
    expect(fetch.mock.calls[1][0]).toBe(SESSION_PATH.DSHWorkspaceManage)
    expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ ...target, action: 'relay', destination: 'native-receiver', text: 'carry this' })
  } finally {
    act(() => {
      useChatStore.setState({ refreshSessionLists })
      useUiStore.getState().closeOverlay()
    })
  }
})

it('hands an extension draft to the composer only when chosen, without submitting it or losing local edits', async () => {
  const target = { sessionId: 'pi-session', cwd: '/project', runtimeId: 'pi' }
  useChatStore.setState({ ...connectedRuntime('pi', { 'pi.session': true }), ...target, conn: 'ready', selectedHostId: 'h',
    sessions: [target], guestIdentity: undefined, historyLoading: false, newSessionPending: false, entries: [] })
  fetch.mockResolvedValueOnce(Response.json({ ok: true, result: { editor: 'draft from extension', status: { source: 'local' },
    widgets: { progress: { lines: ['local output'], placement: 'belowEditor' } }, notices: [] } }))
  render(<><Composer /><RuntimePanels mcpOpen={false} closeMcp={vi.fn()} /></>)
  const textarea = screen.getByRole('textbox')
  fireEvent.change(textarea, { target: { value: 'my existing draft' } })
  act(() => openNative('会话控制', { action: 'ui', draft: {} }))
  fireEvent.click(screen.getByRole('button', { name: '扩展状态、通知与小组件' }))
  await screen.findByText('local output')
  expect(textarea).toHaveValue('my existing draft')
  fireEvent.click(screen.getByRole('button', { name: '放入输入框' }))
  expect(textarea).toHaveValue('draft from extension')
  expect(useUiStore.getState().overlay).toBeFalsy()
  fireEvent.change(textarea, { target: { value: '' } })
  fireEvent.keyDown(textarea, { key: 's', ctrlKey: true })
  expect(textarea).toHaveValue('my existing draft')
  expect(fetch).toHaveBeenCalledTimes(1)
})

it('reads the selected deferred picture only, aborts the previous one and releases it on session switch', async () => {
  const revoke = vi.fn()
  vi.stubGlobal('URL', class extends URL {
    static createObjectURL = () => 'blob:selected'
    static revokeObjectURL = revoke
  })
  const target = { sessionId: 'active', cwd: '/project', runtimeId: 'codex' }
  useChatStore.setState({ ...connectedRuntime('codex', { 'codex.turns': true }), ...target,
    conn: 'ready', selectedHostId: 'h', sessions: [target], guestIdentity: undefined, historyLoading: false,
    newSessionPending: false, workspaceEpoch: 1, entries: [] })
  const imageRef = { turnId: 'turn', itemId: 'upload', index: 1, sourceKey: 'original', threadId: 'foreign' }
  const reply = (result: unknown) => Response.json({ ok: true, result })
  let finish!: (response: Response) => void
  fetch.mockResolvedValueOnce(reply({ data: [
    { item: { type: 'userMessage', content: [{ type: 'text' }, { type: 'image', imageRef }] } },
    { item: { type: 'imageGeneration', imageRef: { turnId: 'later', itemId: 'generated', index: 0 } } },
  ] })).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    .mockResolvedValueOnce(reply({ media: [{ name: 'chosen.png', mime: 'image/png', base64: 'AQID' }] }))
  render(<RuntimePanels mcpOpen={false} closeMcp={vi.fn()} />)
  act(() => openNative('回合', { action: 'items', draft: { cursor: 'next-page' } }))
  fireEvent.click(screen.getByRole('button', { name: '回合条目列表' }))
  const first = await screen.findByRole('button', { name: '图片 1' })
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(fetch.mock.calls[0][0]).toBe(SESSION_PATH.CodexTurns)
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({ ...target, action: 'items', cursor: 'next-page', deferImages: true })
  fireEvent.click(first)
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ ...target, action: 'image', turnId: 'turn', itemId: 'upload', index: 1, sourceKey: 'original' })
  fireEvent.click(screen.getByRole('button', { name: '图片 2' }))
  expect(fetch.mock.calls[1][2].signal.aborted).toBe(true)
  expect(JSON.parse(fetch.mock.calls[2][1].body)).toEqual({ ...target, action: 'image', turnId: 'later', itemId: 'generated', index: 0 })
  const image = await screen.findByRole('img')
  await act(async () => finish(reply({ media: [{ name: 'late.png', mime: 'image/png', base64: 'BAUG' }] })))
  expect(image.getAttribute('alt')).toBe('chosen.png')
  expect(screen.getByRole('link').getAttribute('download')).toBe('chosen.png')
  act(() => useChatStore.setState({ sessionId: 'changed' }))
  expect(useUiStore.getState().overlay).toBeFalsy()
  expect(screen.queryByRole('img')).toBeNull()
  expect(revoke).toHaveBeenCalledWith('blob:selected')
})
