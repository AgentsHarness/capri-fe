// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { promptRpc } from './prompt'
import { LocalTransport } from '../localTransport'
import type { TransportCore } from '../transport'
import type { ContentBlock } from '../types'

const BLOCKS: ContentBlock[] = [{ type: 'text', text: 'hi' }]

type FetchArgs = [url: string, init?: RequestInit, opts?: { idempotencyKey?: string }]

function coreWith(fetch: ReturnType<typeof vi.fn>): TransportCore {
  return { url: (p: string) => p, fetch } as unknown as TransportCore
}

function response(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status })
}

/** 三参 mock：调用点要按 (url, init, opts) 断言。 */
function fetchMock(): ReturnType<typeof vi.fn> {
  return vi.fn(async (..._args: FetchArgs) => response({ ok: true }))
}

describe('promptRpc.prompt 的幂等键', () => {
  it('只采信目标 Host、会话和操作身份均匹配的送达结果', async () => {
    const receipt = { ok: true, hostId: 'h', sessionId: 's', promptId: 'task', state: 'running' }
    const fetch = vi.fn(async (..._args: FetchArgs) => response(receipt))
    const core = coreWith(fetch)
    const query = () => promptRpc.promptStatus.call(core, 'h', 's', 'task')
    expect(await query()).toBe('running')
    expect(fetch.mock.calls[0][0]).toBe('/api/prompt/status')
    expect(fetch.mock.calls[0][2]).toMatchObject({ idempotencyKey: 'task:status' })
    for (const key of ['hostId', 'sessionId', 'promptId', 'state']) {
      fetch.mockResolvedValueOnce(response({ ...receipt, [key]: 'other' }))
      expect(await query()).toBe('unknown')
    }
    fetch.mockResolvedValueOnce(response({ ...receipt, promptId: 'wrong' }))
    await expect(promptRpc.prompt.call(core, BLOCKS, { promptId: 'task', sessionId: 's' }))
      .rejects.toMatchObject({ delivery: 'unknown' })
  })

  it('识别经中继返回的旧回执', async () => {
    const core = coreWith(vi.fn(async () => response({ ok: true, replayed: true })))
    await expect(promptRpc.prompt.call(core, BLOCKS, { sessionId: 's' })).resolves.toBe('replayed')
  })

  it.each([
    [503, { ok: false, code: 'not_delivered' }, 'not_delivered'],
    [503, { ok: false, code: 'unknown' }, 'unknown'],
    [503, { ok: false }, 'unknown'],
    [200, {}, 'unknown'],
  ] as const)('回执 %s %o → %s', async (status, body, delivery) => {
    const core = coreWith(vi.fn(async () => response(body, status)))
    await expect(promptRpc.prompt.call(core, BLOCKS, { sessionId: 's' })).rejects.toMatchObject({ status, delivery })
  })

  it('promptId 同时进 body.meta 与 idempotencyKey', async () => {
    const fetch = fetchMock()
    const core = coreWith(fetch)

    await promptRpc.prompt.call(core, BLOCKS, { promptId: 'pid-1', sessionId: 's1' })

    expect(fetch.mock.calls[0][2]).toMatchObject({ idempotencyKey: 'pid-1' })
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({
      blocks: BLOCKS,
      sessionId: 's1',
      meta: { promptId: 'pid-1' },
    })
  })

  it('单次引导在对应的 prompt 上携带 streamingBehavior', async () => {
    const fetch = fetchMock()
    await promptRpc.prompt.call(coreWith(fetch), BLOCKS, { promptId: 'p1', sessionId: 's1', steer: true })
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body))).toEqual({
      blocks: BLOCKS, sessionId: 's1', meta: { promptId: 'p1', streamingBehavior: 'steer' },
    })
  })

  it.each([0, 60, 86400])('提问时限 %i 与引导、消息身份一起发送', async questionTimeoutSecs => {
    const fetch = fetchMock()
    await promptRpc.prompt.call(coreWith(fetch), BLOCKS, { promptId: 'p1', sessionId: 's1', steer: true, questionTimeoutSecs })
    expect(JSON.parse(String(fetch.mock.calls[0][1]?.body)).meta).toEqual({
      promptId: 'p1', streamingBehavior: 'steer', questionTimeoutSecs,
    })
  })

  it('没有 promptId 也发键（每次调用新键）', async () => {
    const fetch = fetchMock()
    const core = coreWith(fetch)

    await promptRpc.prompt.call(core, BLOCKS, { sessionId: 's' })
    await promptRpc.prompt.call(core, BLOCKS, { sessionId: 's' })

    const first = fetch.mock.calls[0][2]?.idempotencyKey
    const second = fetch.mock.calls[1][2]?.idempotencyKey
    expect(first).toEqual(expect.any(String))
    expect(second).toEqual(expect.any(String))
    expect(second).not.toBe(first)
  })

  it('同一 promptId 重发 → wire 上同一个 Idempotency-Key 头', async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => response({ ok: true }))
    vi.stubGlobal('fetch', fetchMock)
    try {
      const t = new LocalTransport()
      await t.prompt(BLOCKS, { sessionId: 's', promptId: 'pid-resend' })
      await t.prompt(BLOCKS, { sessionId: 's', promptId: 'pid-resend' })

      const keys = fetchMock.mock.calls.map((call) =>
        new Headers(call[1]?.headers).get('Idempotency-Key'),
      )
      expect(keys).toEqual(['pid-resend', 'pid-resend'])
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('promptRpc 应答的幂等键', () => {
  function permission(core: TransportCore, requestId: string, optionId: string) {
    return promptRpc.respondClientRequest.call(core, { requestId, sessionId: 's', receivedAt: 2, interactionKind: 'permission' },
      { result: { outcome: 'accepted', optionId } })
  }

  it('没有有效回执时复用原始 URI、载荷和键，同名请求按会话和收到时间隔离', async () => {
    const fetch = fetchMock().mockImplementation(async () => response({}))
    const core = coreWith(fetch)
    for (const target of [{ sessionId: 's', receivedAt: 2 }, { sessionId: 's', receivedAt: 2 },
      { sessionId: 's', receivedAt: 3 }, { sessionId: 'other', receivedAt: 2 }]) {
      await expect(promptRpc.respondClientRequest.call(core, { requestId: 'scoped', ...target, interactionKind: 'plan' }, { result: { outcome: 'cancelled' } }))
        .rejects.toMatchObject({ delivery: 'unknown' })
    }
    const [first, second, newer, other] = fetch.mock.calls
    expect(first).toEqual(second)
    expect(JSON.parse(first[1].body)).toEqual({ requestId: 'scoped', interactionKind: 'plan', sessionId: 's', receivedAt: 2, result: { outcome: 'cancelled' } })
    expect(new Set([first, newer, other].map(call => call[2].idempotencyKey)).size).toBe(3)
  })

  it('权限应答网络失败后重试沿用首次键（卡片还在，重试不能二次执行）', async () => {
    const fetch = fetchMock()
    fetch
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(async (..._args: FetchArgs) => response({ ok: true }))
    const core = coreWith(fetch)

    await expect(
      permission(core, 'req-retry-1', 'allow'),
    ).rejects.toThrow('offline')
    await permission(core, 'req-retry-1', 'allow')

    const first = fetch.mock.calls[0][2]?.idempotencyKey
    const second = fetch.mock.calls[1][2]?.idempotencyKey
    expect(first).toEqual(expect.any(String))
    expect(second).toBe(first)
  })

  it('客户端请求应答网络失败后重试沿用首次键', async () => {
    const fetch = fetchMock()
    fetch
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(async (..._args: FetchArgs) => response({ ok: true }))
    const core = coreWith(fetch)

    await expect(
      promptRpc.respondClientRequest.call(core, { requestId: 'req-retry-2', sessionId: 's', receivedAt: 2, interactionKind: 'plan' }, { result: { outcome: 'approved' } }),
    ).rejects.toThrow('offline')
    await promptRpc.respondClientRequest.call(core, { requestId: 'req-retry-2', sessionId: 's', receivedAt: 2, interactionKind: 'plan' }, { result: { outcome: 'approved' } })

    expect(fetch.mock.calls[1][2]?.idempotencyKey).toBe(
      fetch.mock.calls[0][2]?.idempotencyKey,
    )
  })

  it('不同 requestId 各自独立的键', async () => {
    const fetch = fetchMock()
    const core = coreWith(fetch)

    await permission(core, 'req-a', 'allow')
    await permission(core, 'req-b', 'allow')

    const a = fetch.mock.calls[0][2]?.idempotencyKey
    const b = fetch.mock.calls[1][2]?.idempotencyKey
    expect(a).toEqual(expect.any(String))
    expect(b).toEqual(expect.any(String))
    expect(b).not.toBe(a)
  })

  it('同一 requestId 改选不同 option → 换新键（同键不同 body 会 409）', async () => {
    const fetch = fetchMock()
    fetch
      .mockRejectedValueOnce(new Error('offline'))
      .mockImplementationOnce(async (..._args: FetchArgs) => response({ ok: true }))
    const core = coreWith(fetch)

    await expect(
      permission(core, 'req-switch', 'allow'),
    ).rejects.toThrow('offline')
    await permission(core, 'req-switch', 'deny')

    const first = fetch.mock.calls[0][2]?.idempotencyKey
    const second = fetch.mock.calls[1][2]?.idempotencyKey
    expect(first).toEqual(expect.any(String))
    expect(second).toEqual(expect.any(String))
    expect(second).not.toBe(first)
  })
})
