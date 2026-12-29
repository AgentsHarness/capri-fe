// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { transport } from '../../api/client'
import { connectedRuntime } from '../../test/runtime'
import { useChatStore } from '../chat'

const get = useChatStore.getState
const refreshSessions = vi.fn(async () => {})

beforeEach(() => {
  refreshSessions.mockClear()
  useChatStore.setState({
    ...connectedRuntime('codex', { modelPreview: true, modelSwitch: true, modelCatalog: true }),
    conn: 'ready', sessionId: undefined, emptyCwd: '/project', entries: [], pendingModel: undefined,
    refreshSessions,
  })
  vi.spyOn(transport, 'prompt').mockResolvedValue(undefined)
})

afterEach(() => {
  vi.restoreAllMocks()
})

it.each([
  [200, { ok: false, code: -32602, error: 'unknown variant in config' }],
  [400, { ok: false, error: 'timeout setting is invalid' }],
  [503, { ok: false, code: 'not_delivered', error: 'Host 已断开' }],
] as const)('明确拒绝时保留错误原文，停止首条发送 %s', async (status, body) => {
  vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json(body, { status }))
  await get().send('first')
  expect(get().entries).toMatchObject([{ kind: 'error', text: `创建会话失败: ${body.error}` }])
  expect(refreshSessions).not.toHaveBeenCalled()
  expect(transport.prompt).not.toHaveBeenCalled()
})

it.each([
  [Response.json({ ok: false, code: 'unknown', error: '中继未收到回执' }, { status: 503 }), '中继未收到回执'],
  [Response.json({ ok: false, code: 'idempotency_in_progress', error: '请求执行中' }, { status: 409 }), '请求执行中'],
  [Response.json({ ok: true }), '会话 ID'],
  [new TypeError('Load failed'), 'Load failed'],
  [new DOMException('请求已取消', 'AbortError'), '请求已取消'],
  [new DOMException('signal timed out', 'TimeoutError'), 'signal timed out'],
] as const)('创建回执不确定时保留原因并核对列表 %#', async (result, reason) => {
  const fetch = vi.spyOn(globalThis, 'fetch')
  if (result instanceof Response) fetch.mockResolvedValue(result)
  else fetch.mockRejectedValue(result)
  await get().send('first')
  const entry = get().entries.at(-1)
  expect.assert(entry?.kind === 'error')
  expect(entry.text).toContain(reason)
  expect(entry.text).toContain('核对会话列表')
  expect(entry.text).not.toContain('创建会话失败')
  expect(refreshSessions).toHaveBeenCalledOnce()
  expect(transport.prompt).not.toHaveBeenCalled()
})

it('模型预检断网时尚未创建会话', async () => {
  useChatStore.setState({ pendingModel: { modelId: 'sample' } })
  vi.spyOn(transport, 'runtimeModels').mockRejectedValue(new TypeError('Load failed'))
  const create = vi.spyOn(transport, 'newSession')
  await get().send('first')
  expect(get().entries).toMatchObject([{ kind: 'error', text: expect.stringContaining('Load failed') }])
  expect(create).not.toHaveBeenCalled()
  expect(refreshSessions).not.toHaveBeenCalled()
})
