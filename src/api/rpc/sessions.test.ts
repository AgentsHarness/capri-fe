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

/** 最小 TransportCore：只提供 rewindExecute 用到的 fetch/url。 */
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

it('保留工作区摘要和恢复响应中的运行时标识', async () => {
  const row = { info: { id: 'opaque', cwd: '/repo' }, runtimeId: 'example' }
  const t = rpcThis({ ok: true, result: { all_sessions: { '/repo': [row] } } })
  const groups = await sessionsRpc.workspaceList.call(t)
  expect(groups[0]?.sessions[0]?.runtimeId).toBe('example')
  const loaded = await sessionsRpc.loadSession.call(rpcThis({ ok: true, runtimeId: 'example' }), 'opaque', '/repo')
  expect(loaded.runtimeId).toBe('example')
})

describe('sessionsRpc.rewindExecute', () => {
  it('rejects nested failures, changed modes and wrong indices', async () => {
    for (const result of [
      { success: false, result: { success: true } },
      { success: true, target_prompt_index: 1 },
      { success: true, mode: 'files_only' },
    ]) {
      await expect(sessionsRpc.rewindExecute.call(rpcThis({ ok: true, result }), 's', 0)).rejects.toThrow()
    }
  })
  it('透传 targetIndex/mode，解析 snake_case 回退结果字段', async () => {
    const t = rpcThis({
      ok: true,
      result: {
        success: true,
        target_prompt_index: 2,
        prompt_text: '回退点 prompt',
        reverted_files: ['a.txt'],
      },
    })
    const res = await sessionsRpc.rewindExecute.call(t, 's1', 2, 'all')
    expect(t.fetch).toHaveBeenCalledWith(
      '/api/rewind-execute',
      expect.objectContaining({
        body: JSON.stringify({ sessionId: 's1', targetIndex: 2, mode: 'all' }),
      }),
      expect.objectContaining({ idempotencyKey: expect.any(String) }),
    )
    expect(res.targetPromptIndex).toBe(2)
    expect(res.promptText).toBe('回退点 prompt')
    expect(res.revertedFiles).toEqual(['a.txt'])
  })

  it('camelCase targetPromptIndex 同样解析', async () => {
    const t = rpcThis({ ok: true, result: { success: true, targetPromptIndex: 0 } })
    const res = await sessionsRpc.rewindExecute.call(t, 's1', 0)
    expect(res.targetPromptIndex).toBe(0)
  })

  it('响应缺 target 字段 → 不带 targetPromptIndex（本地截断回退到纯重载）', async () => {
    const t = rpcThis({ ok: true, result: { success: true, prompt_text: 'x' } })
    const res = await sessionsRpc.rewindExecute.call(t, 's1', 1)
    expect(res.targetPromptIndex).toBeUndefined()
  })

  it('result.success=false → 抛错（回退未被接受，滚动区保持不变）', async () => {
    const t = rpcThis({
      ok: true,
      result: { success: false, error: 'Cannot rewind to prompt #9' },
    })
    await expect(sessionsRpc.rewindExecute.call(t, 's1', 9)).rejects.toThrow(
      'Cannot rewind to prompt #9',
    )
  })
})

describe('history contract v5', () => {
  const target = { runtimeId: 'other', cwd: '/ws' }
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
    const point = { index: 0, entryId: 'p' }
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
