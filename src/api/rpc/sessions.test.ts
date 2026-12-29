// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { parseSessionUsage, sessionsRpc } from './sessions'
import { parseSessionStats } from './sessionStats'
import { runtimesRpc } from './runtimes'
import type { TransportCore } from '../transport'

it('Capri separates context occupancy, missing data and cumulative consumption', () => {
  const snapshot = { totalTokens: 90000, costUsd: 1.2, cacheCreationTokens: 234, context: { used: 0, size: 64000 } }
  expect(parseSessionStats(snapshot)).toMatchObject(snapshot)
  expect(parseSessionStats({ context: { used: null, size: 64000 } }).context).toEqual({ used: null, size: 64000 })
  expect(parseSessionStats({ totalTokens: 100 }).context).toBeUndefined()
  expect(parseSessionStats({ context: { used: -1, size: 64000 } }).context).toBeUndefined()
})

/** 最小 TransportCore：只提供会话操作用到的 fetch/url。 */
function rpcThis(respond: unknown) {
  return {
    url: (p: string) => p,
    fetch: vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => respond,
    }),
  } as unknown as TransportCore
}

describe('原生全文搜索', () => {
  const request = { runtimeId: 'codex', query: '会话', limit: 2 }
  const a = { sessionId: 'a', cwd: '/repo', runtimeId: 'codex', summary: '会话 A', updatedAt: '', snippet: '初始' }
  const b = { ...a, sessionId: 'b', summary: '会话 B' }
  const frame = (packet: unknown) => `data: ${JSON.stringify(packet)}\r\n\r\n`
  const eventStream = (source: UnderlyingDefaultSource<Uint8Array>) => {
    const t = rpcThis(undefined)
    vi.mocked(t.fetch).mockResolvedValue(new Response(new ReadableStream(source), {
      headers: { 'Content-Type': 'text/event-stream; charset=UTF-8' },
    }))
    return t
  }

  it('处理跨数据块的中文、合并同会话的预览，最终按服务端的顺序和范围替换', async () => {
    const updated = { ...a, snippet: '第二次' }
    const data = new TextEncoder().encode(': ping\n\n' + frame({ ok: true, partial: true, result: [a] }) +
      frame({ ok: true, partial: true, result: [updated, b] }) + frame({ ok: true, result: [b] }))
    const t = eventStream({ start(stream) {
      const boundary = data.findIndex(byte => byte > 127) + 1
      stream.enqueue(data.slice(0, boundary))
      stream.enqueue(data.slice(boundary))
      stream.close()
    } })
    const preview = vi.fn()
    const result = await sessionsRpc.searchNativeHistory.call(t, request, undefined, preview)
    expect(preview.mock.calls).toEqual([[[a]], [[updated, b]]])
    expect(result.hits).toEqual([b])
    expect(t.fetch).toHaveBeenCalledWith(expect.any(String), expect.objectContaining({
      headers: expect.objectContaining({ Accept: 'text/event-stream' }), body: JSON.stringify(request),
    }), expect.anything())
  })

  it('Hub 的单次 JSON 响应也要校验归属', async () => {
    const read = (hit: object) => sessionsRpc.searchNativeHistory.call(rpcThis({ ok: true, result: [hit] }), request, undefined, vi.fn())
    await expect(read(a)).resolves.toEqual({ hits: [a], bootstrapping: false })
    await expect(read({ ...a, runtimeId: 'dsh' })).rejects.toThrow()
  })

  it.each([
    { ok: true, partial: true, result: [a] },
    { ok: true, partial: true, result: [{ ...a, runtimeId: 'dsh' }] },
    { ok: false, error: 'offline' },
  ])('拒绝只有预览、归属错误或失败的响应 %#', async packet => {
    const t = eventStream({ start(stream) {
      stream.enqueue(new TextEncoder().encode(frame(packet)))
      stream.close()
    } })
    const preview = vi.fn()
    await expect(sessionsRpc.searchNativeHistory.call(t, request, undefined, preview)).rejects.toThrow()
    if (packet.result?.[0]?.runtimeId !== 'codex') expect(preview).not.toHaveBeenCalled()
  })

  it('收到首批结果后取消请求会释放仍在等下一帧的 reader', async () => {
    const cancelled = vi.fn()
    const controller = new AbortController()
    const t = eventStream({
      start(stream) { stream.enqueue(new TextEncoder().encode(frame({ ok: true, partial: true, result: [a] }))) },
      cancel: cancelled,
    })
    const read = sessionsRpc.searchNativeHistory.call(t, request, controller.signal, () => queueMicrotask(() => controller.abort()))
    await expect(read).rejects.toMatchObject({ name: 'AbortError' })
    expect(cancelled).toHaveBeenCalledOnce()
  })
})

describe('sessionState', () => {
  const row = { sessionId: 'opaque', runtimeId: 'sample', busy: true, awaitingInput: false,
    state: 'active', compacting: true, context: { used: 7, size: 100 }, reasoningEffort: 'high' }
  const read = (value: unknown) => sessionsRpc.sessionState.call(rpcThis(value), 'opaque')

  it('透传完整快照和运行时标识', async () => {
    expect(await read({ ok: true, session: row })).toEqual(row)
  })

  it('拒绝缺少确认、跨会话和旧格式的状态', async () => {
    await expect(read({ ok: false, error: 'offline' })).rejects.toThrow('offline')
    await expect(read({ session: row })).rejects.toThrow()
    for (const invalid of [{ sessionId: 'foreign' }, { sessionId: undefined }, { state: undefined },
      { state: 'other' }, { busy: 1 }, { awaitingInput: undefined }]) {
      await expect(read({ ok: true, session: { ...row, ...invalid } })).rejects.toThrow()
    }
  })
})

it('保留工作区摘要和恢复响应中的运行时标识', async () => {
  const row = { info: { id: 'opaque', cwd: '/repo' }, runtimeId: 'example' }
  const t = rpcThis({ ok: true, result: { all_sessions: { '/repo': [row] } } })
  const groups = await sessionsRpc.workspaceList.call(t)
  expect(groups[0]?.sessions[0]?.runtimeId).toBe('example')
  const loaded = await sessionsRpc.sessionResume.call(rpcThis({ ok: true, result: { runtimeId: 'example' } }), { sessionId: 'opaque', cwd: '/repo' })
  expect(loaded.runtimeId).toBe('example')
})

describe('history contract', () => {
  const target = { runtimeId: 'other', cwd: '/ws' }
  it.each([
    ['loadSessionHistory', '/api/session-updates', 502],
    ['sessionStats', '/api/session-stats', 500],
  ] as const)('%s 保留 Host 的原始错误，网关错误页回退到接口和状态码', async (method, path, status) => {
    const t = rpcThis(undefined)
    const read = () => method === 'loadSessionHistory'
      ? sessionsRpc.loadSessionHistory.call(t, 's', '/ws')
      : sessionsRpc.sessionStats.call(t, 's', '/ws')
    const error = 'sqlite3: unable to open database file: CreateFile /C:: invalid filename'
    for (const httpStatus of [status, 200]) {
      vi.mocked(t.fetch).mockResolvedValueOnce(Response.json({ ok: false, error, code: 'db' }, { status: httpStatus }))
      await expect(read()).rejects.toMatchObject({ message: error, httpStatus, code: 'db' })
    }
    for (const body of [null, '<html>Bad gateway</html>']) {
      vi.mocked(t.fetch).mockResolvedValueOnce(new Response(body, { status }))
      await expect(read()).rejects.toMatchObject({
        httpStatus: status,
        message: expect.stringMatching(new RegExp(`${path}.*${status}`)),
      })
    }
    vi.mocked(t.fetch).mockResolvedValueOnce(new Response('{'))
    await expect(read()).rejects.toThrow(path)
  })

  it('distinguishes empty history from metadata and rejects unowned or malformed pages', async () => {
    const read = (page: object) => sessionsRpc.loadSessionHistory.call(rpcThis({ ok: true, ...page }), 's', '/ws')
    const empty = { sessionId: 's', updates: [] }
    const meta = { sessionId: 's', projected: 'meta', omittedBytes: 0 }
    await expect(read(empty)).resolves.toMatchObject(empty)
    await expect(read(meta)).resolves.toMatchObject(meta)
    for (const page of [{ updates: [] }, { ...empty, sessionId: 'other' }, { sessionId: 's' },
      { ...empty, updates: null }, { ...meta, updates: [] }, { ...empty, ok: undefined }]) {
      await expect(read(page)).rejects.toThrow()
    }
  })

  it('requires an explicit file-change flag on every rewind point', async () => {
    const req = { ...target, sessionId: 'opaque', action: 'list' as const }
    const read = (point: object) => runtimesRpc.sessionRewind.call(rpcThis({ ok: true, result: { points: [point] } }), req)
    const point = { index: 0, entryId: 'p' }
    await expect(read({ ...point, hasFileChanges: false })).resolves.toHaveProperty('points.0.hasFileChanges', false)
    await expect(read(point)).rejects.toThrow()
    await expect(read({ ...point, hasFileChanges: 'false' })).rejects.toThrow()
  })

  it('binds writes to the source and preserves the exact key and locator', async () => {
    const t = rpcThis({ ok: true, result: { ...target, sessionId: 'child', includesTurn: true } })
    await runtimesRpc.sessionBranch.call(t, 'opaque', 'fork', 'user-2', target, 'retry')
    expect(t.fetch).toHaveBeenCalledWith('/api/session/branch', expect.objectContaining({
      body: JSON.stringify({ sessionId: 'opaque', action: 'fork', entryId: 'user-2', ...target }),
    }), { idempotencyKey: 'retry' })
    await expect(runtimesRpc.sessionBranch.call(t, 'opaque', 'fork', '', target)).rejects.toThrow()
    await expect(runtimesRpc.sessionBranch.call(t, 'opaque', 'clone', undefined, { ...target, cwd: '/other' })).rejects.toThrow()
    expect(t.fetch).toHaveBeenCalledTimes(2)
  })

  it('rejects ambiguous locators, incomplete previews and unsuccessful receipts', async () => {
    const tree = rpcThis({ ok: true, result: { tree: [{ entryId: 'leaf', text: 'not a selectable prompt' }] } })
    await expect(runtimesRpc.sessionBranch.call(tree, 'opaque', 'tree', undefined, target)).rejects.toThrow()
    const req = { ...target, sessionId: 'opaque', action: 'preview' as const, mode: 'files_only' as const, entryId: 'p' }
    const point = { index: 0, entryId: 'p', hasFileChanges: false }
    const duplicate = rpcThis({ ok: true, result: { points: [point, { ...point, index: 1 }] } })
    await expect(runtimesRpc.sessionRewind.call(duplicate, { ...req, action: 'list' })).rejects.toThrow()
    for (const result of [
      { mode: 'all', targetPromptIndex: 0, previewId: 'v', cleanFiles: ['a'] },
      { mode: req.mode, targetPromptIndex: 0, previewId: 'v' },
      { mode: req.mode, targetPromptIndex: 0, success: false },
    ]) await expect(runtimesRpc.sessionRewind.call(rpcThis({ ok: true, result }), req)).rejects.toThrow()
    const t = rpcThis({ ok: true, result: { mode: req.mode, targetPromptIndex: 0, cleanFiles: ['a'], previewId: 'v' } })
    await runtimesRpc.sessionRewind.call(t, req)
    expect(t.fetch).toHaveBeenCalledWith('/api/session/rewind', expect.objectContaining({ body: JSON.stringify(req) }))
    const execute = { ...req, action: 'execute' as const, previewId: 'v', confirmed: true }
    await runtimesRpc.sessionRewind.call(t, execute, 'same-key')
    expect(t.fetch).toHaveBeenLastCalledWith('/api/session/rewind', expect.objectContaining({ body: JSON.stringify(execute) }), { idempotencyKey: 'same-key' })
  })
})

describe('sessionsRpc.newSession', () => {
  it('保留 HTTP 200 下 Agent 拒绝创建的错误码和原文', async () => {
    const error = 'unknown variant in config'
    const t = rpcThis({ ok: false, code: -32602, error })
    await expect(sessionsRpc.newSession.call(t)).rejects.toMatchObject({
      httpStatus: 200, code: -32602, message: error,
    })
  })

  it('idempotencyKey 进 fetch opts，且不混进请求体', async () => {
    const t = rpcThis({ ok: true, sessionId: 's1' })
    await sessionsRpc.newSession.call(t, { cwd: '/w', idempotencyKey: 'pid-1:session' })

    const calls = vi.mocked(t.fetch).mock.calls
    expect(calls[0]?.[2]).toMatchObject({
      idempotencyKey: 'pid-1:session',
    })
    expect(JSON.parse(String(calls[0]?.[1]?.body))).toEqual({ cwd: '/w' })
  })
})

describe('sessionsRpc.sessionUsage', () => {
  it('POST /api/session/usage，解开 usage 信封', async () => {
    const t = rpcThis({
      ok: true,
      result: { usage: { inputTokens: 5, modelCalls: 1 } },
    })
    const res = await sessionsRpc.sessionUsage.call(t, { sessionId: 's1' })
    expect(t.fetch).toHaveBeenCalledWith(
      '/api/session/usage',
      expect.objectContaining({
        body: JSON.stringify({ sessionId: 's1' }),
      }),
    )
    expect(res).toEqual({ inputTokens: 5, modelCalls: 1 })
  })
})

describe('parseSessionUsage', () => {
  it('解 { usage: PromptUsage } 信封 + camelCase', () => {
    expect(
      parseSessionUsage({
        usage: {
          inputTokens: 100,
          outputTokens: 10,
          modelCalls: 1,
          costUsdTicks: 20_000_000,
          numTurns: 3,
          modelUsage: { grok: { inputTokens: 100, outputTokens: 10 } },
        },
      }),
    ).toEqual({
      inputTokens: 100,
      outputTokens: 10,
      modelCalls: 1,
      costUsdTicks: 20_000_000,
      numTurns: 3,
      modelUsage: { grok: { inputTokens: 100, outputTokens: 10 } },
    })
  })

  it('扁平 PromptUsage + snake_case', () => {
    expect(
      parseSessionUsage({
        input_tokens: 8,
        cost_usd_ticks: 0,
        usage_is_incomplete: true,
        cost_is_partial: true,
        model_usage: { a: { input_tokens: 8, api_duration_ms: 500 } },
      }),
    ).toEqual({
      inputTokens: 8,
      costUsdTicks: 0,
      costIsPartial: true,
      usageIsIncomplete: true,
      modelUsage: { a: { inputTokens: 8, apiDurationMs: 500 } },
    })
  })

  it('脏数据 / 非对象 → 空对象', () => {
    expect(parseSessionUsage(null)).toEqual({})
    expect(parseSessionUsage([])).toEqual({})
    expect(parseSessionUsage('nope')).toEqual({})
  })
}
)
