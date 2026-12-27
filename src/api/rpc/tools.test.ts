// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { catalogRpc } from './catalogs'
import { toolsRpc } from './grok/tools'
import { runtimesRpc } from './runtimes'
import type { CatalogWorkflow } from '../types/session.catalogs.generated'
import type { TransportCore } from '../transport'

/** Transport core whose fetch replies with a canned host body. */
function coreWithBody(
  body: unknown,
  status = 200,
): TransportCore & { fetch: ReturnType<typeof vi.fn> } {
  return {
    mode: 'local',
    url: (path: string) => `http://host.test${path}`,
    urlForHost: () => null,
    apiBase: () => 'http://host.test',
    prefsOrigin: () => 'http://host.test',
    fetch: vi.fn().mockResolvedValue(new Response(JSON.stringify(body), { status })),
  }
}

describe('command catalog RPC', () => {
  it('distinguishes malformed lists from empty extension inventories', async () => {
    await expect(catalogRpc.pluginsList.call(coreWithBody({ ok: true, result: {} }), { runtimeId: 'grok' })).rejects.toThrow()
    await expect(catalogRpc.hooksList.call(coreWithBody({ ok: true, result: { hooks: 'bad' } }), { sessionId: 's1' })).rejects.toThrow()
    await expect(catalogRpc.pluginsList.call(coreWithBody({ ok: true, result: [] }), { runtimeId: 'grok' })).resolves.toMatchObject({ plugins: [] })
    await expect(catalogRpc.hooksList.call(coreWithBody({ ok: true, result: { hooks: [] } }), { sessionId: 's1' })).resolves.toMatchObject({ hooks: [] })
  })

  it('accepts omitted workflow members but rejects malformed run data', async () => {
    const list = (result: unknown[]) => catalogRpc.workflowsList.call(coreWithBody({ ok: true, result }), { sessionId: 's1' })
    const run: CatalogWorkflow = { name: 'check', runId: 'r1', status: 'aborted' }
    await expect(list([run, { ...run, runId: 'r2', members: [] }])).resolves.toMatchObject([
      { runId: 'r1', source: 'aborted', members: [] }, { runId: 'r2', members: [] },
    ])
    for (const members of [null, {}, [{ phase: 'pending' }]]) {
      await expect(list([{ ...run, members }])).rejects.toThrow('工作流')
    }
    await expect(list([{ name: 'check', members: [] }])).rejects.toThrow('工作流记录格式错误')
  })

  it('binds the request to the exact session, runtime and workspace, and projects only public tokens', async () => {
    const core = coreWithBody({ ok: true, result: [
      { name: 'build', aliases: ['go', '/private/path'], source: 'prompt', invocation: '/tool:Build', path: '/private', script: 'private' },
      { name: 'skill:review', source: 'skill', enabled: false, argHint: 'branch' },
      { name: 'inspect', input: { hint: 'private' }, _meta: { qualifiedName: 'team:inspect', scope: 'team', path: '/private' } },
      { name: 'bad', invocation: '/tool --other' },
      { name: ' padded ' }, { name: 'no-target', invocation: null },
    ] })
    const commands = await runtimesRpc.runtimeCommands.call(core, 'opaque', 'demo', '/project')
    expect(core.fetch.mock.calls[0][0]).toBe('http://host.test/api/session/commands')
    expect(JSON.parse(core.fetch.mock.calls[0][1].body)).toEqual({ sessionId: 'opaque', runtimeId: 'demo', cwd: '/project' })
    expect(JSON.parse(JSON.stringify(commands))).toEqual([
      { name: 'build', aliases: ['go'], source: 'prompt', invocation: '/tool:Build' },
      { name: 'skill:review', source: 'skill', enabled: false, argHint: 'branch', invocation: '/skill:review' },
      { name: 'inspect', source: 'runtime', invocation: '/inspect' },
    ])
    await expect(runtimesRpc.runtimeCommands.call(coreWithBody({ ok: true }), 'opaque')).rejects.toThrow()
  })

  it.each(['skills/manage', 'hooks/manage'])('sends %s with an idempotency key', async (path) => {
    const core = coreWithBody({ ok: true, result: { enabled: false } })
    const change = () => path === 'skills/manage'
      ? catalogRpc.toggleSkill.call(core, { sessionId: 'opaque', cwd: '/one', runtimeId: 'grok', name: 'build', enabled: false })
      : catalogRpc.changeHook.call(core, 'opaque', undefined, 'grok')
    await change()
    const [call] = core.fetch.mock.calls
    expect(call[0]).toBe(`http://host.test/api/session/catalog/${path}`)
    expect(JSON.parse(call[1].body)).not.toHaveProperty('idempotencyKey')
    expect(call[2]).toEqual({ idempotencyKey: expect.any(String) })
  })
})

describe('toolsRpc.memoryFlush', () => {
  it('剥掉 {ok, result} 信封，返回 agent 的 MemoryFlushResponse', async () => {
    const core = coreWithBody({
      ok: true,
      result: { flushed: true, disposition: 'flushed', through_turn: 12 },
    })
    const res = await toolsRpc.memoryFlush.call(core, 's1')
    expect(String(core.fetch.mock.calls[0][0])).toBe('http://host.test/api/extensions/grok/memory/flush')
    expect(JSON.parse(String(core.fetch.mock.calls[0][1]?.body))).toEqual({ sessionId: 's1' })
    expect(res).toEqual({ flushed: true, disposition: 'flushed', through_turn: 12 })
  })

  it('关掉传输硬超时（timeoutMs: 0）——刷新是模型工作，pager 侧也无截止', async () => {
    const core = coreWithBody({ ok: true, result: { disposition: 'flushed' } })
    await toolsRpc.memoryFlush.call(core, 's1')
    expect(core.fetch.mock.calls[0][2]).toMatchObject({ timeoutMs: 0, idempotencyKey: expect.any(String) })
  })

  it('host 报错 → 抛出它自己的说法', async () => {
    const core = coreWithBody({ ok: false, error: '暂无活动会话' }, 404)
    await expect(toolsRpc.memoryFlush.call(core, 's1')).rejects.toThrow('暂无活动会话')
  })
})

describe('toolsRpc.memoryRewrite', () => {
  it('下发 sessionId + 原文 + 上下文，返回 host 体（调用方读 result.rewritten）', async () => {
    const core = coreWithBody({ ok: true, result: { rewritten: '## 部署' } })
    const res = await toolsRpc.memoryRewrite.call(core, 's1', '部署用 eu-west', 'CWD: /w')
    expect(String(core.fetch.mock.calls[0][0])).toBe('http://host.test/api/extensions/grok/memory/rewrite')
    expect(JSON.parse(String(core.fetch.mock.calls[0][1]?.body))).toEqual({
      sessionId: 's1',
      rawText: '部署用 eu-west',
      contextSummary: 'CWD: /w',
    })
    expect(res).toEqual({ ok: true, result: { rewritten: '## 部署' } })
  })

  it('关掉传输硬超时（timeoutMs: 0）——改写是模型调用，pager 侧也无截止', async () => {
    const core = coreWithBody({ ok: true, result: { rewritten: 'x' } })
    await toolsRpc.memoryRewrite.call(core, 's1', 'note')
    expect(core.fetch.mock.calls[0][2]).toMatchObject({ timeoutMs: 0, idempotencyKey: expect.any(String) })
    // 无 contextSummary 时不下发该键（agent 侧必填字段之外不塞空串）
    expect(JSON.parse(String(core.fetch.mock.calls[0][1]?.body))).toEqual({
      sessionId: 's1',
      rawText: 'note',
    })
  })
})
