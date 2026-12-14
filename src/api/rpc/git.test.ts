// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { gitRpc } from './git'
import { searchRpc } from './search'
import type { TransportCore } from '../transport'

function gitCore(): TransportCore & { fetch: ReturnType<typeof vi.fn> } {
  return {
    mode: 'local', url: (path) => `http://host.test${path}`, urlForHost: () => null,
    apiBase: () => 'http://host.test', prefsOrigin: () => 'http://host.test', fetch: vi.fn<TransportCore['fetch']>(),
  }
}

describe('gitRpc.gitLog', () => {
  it('保留分页、父提交、时间单位和正文，直接请求 Git 历史', async () => {
    const core = gitCore()
    const opts = { cwd: '/work', sessionId: 'opaque', maxCount: 20, skip: 3, range: '@{upstream}..HEAD' }
    const commit = { hash: 'abc', parents: ['p1', 'p2'], refs: 'HEAD -> main', body: 'a\nb', timestamp: 1700000000 }
    core.fetch.mockResolvedValueOnce(Response.json({ ok: true, commits: [commit], hasMore: true }))
    expect(await gitRpc.gitLog.call(core, opts)).toEqual({ ok: true, hasMore: true,
      commits: [{ ...commit, date: '2023-11-14T22:13:20.000Z' }] })
    expect(core.fetch.mock.calls[0].slice(0, 2)).toEqual(['http://host.test/api/git/log', expect.objectContaining({ body: JSON.stringify(opts) })])
    core.fetch.mockResolvedValueOnce(Response.json({ ok: false, error: 'bad range' }))
    await expect(gitRpc.gitLog.call(core, opts)).rejects.toThrow('bad range')
    expect(core.fetch).toHaveBeenCalledTimes(2)
  })

  it('按协商选择写入路径，重试复用请求和键', async () => {
    const core = gitCore()
    const opts = { workspace: true, sessionId: 'opaque', cwd: '/work', paths: ['a'], idempotencyKey: 'stage-1' }
    core.fetch.mockRejectedValueOnce(new Error('timeout')).mockResolvedValueOnce(Response.json({ ok: true, result: {} }))
    await expect(gitRpc.gitStage.call(core, opts)).rejects.toThrow('timeout')
    await gitRpc.gitStage.call(core, opts)
    expect(core.fetch.mock.calls[0]).toEqual(core.fetch.mock.calls[1])
    expect(core.fetch.mock.calls[0]).toEqual(['http://host.test/api/workspace/git/stage',
      expect.objectContaining({ body: JSON.stringify({ sessionId: 'opaque', cwd: '/work', paths: ['a'] }) }), { idempotencyKey: 'stage-1' }])
  })
})

describe('gitRpc.gitRepoState', () => {
  it('POST /api/git/state 并返回 state', async () => {
    const state = {
      mergeInProgress: true,
      rebaseInProgress: false,
      cherryPickInProgress: false,
      conflicts: ['f.txt'],
      conflictCount: 1,
    }
    const core = {
      mode: 'local',
      url: (path: string) => `http://host.test${path}`,
      fetch: vi.fn().mockResolvedValue(new Response(JSON.stringify({ ok: true, state }), { status: 200 })),
    } as unknown as TransportCore & { fetch: ReturnType<typeof vi.fn> }

    const result = await gitRpc.gitRepoState.call(core, { cwd: '/work' })
    expect(result).toEqual(state)
    expect(core.fetch).toHaveBeenCalledWith(
      'http://host.test/api/git/state',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ cwd: '/work' }) }),
    )
  })

  it('非 git 目录 → 抛错', async () => {
    const core = {
      mode: 'local',
      url: (path: string) => `http://host.test${path}`,
      fetch: vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ ok: false, error: 'fatal: not a git repository' }), { status: 200 }),
      ),
    } as unknown as TransportCore & { fetch: ReturnType<typeof vi.fn> }

    await expect(gitRpc.gitRepoState.call(core, { cwd: '/tmp' })).rejects.toThrow('not a git repository')
  })
})

describe('工作区只读 RPC', () => {
  it('POST 工作区目录、会话和单文件预览范围，不带幂等键或 shell 命令', async () => {
    const core = gitCore()
    const scope = { cwd: '/work', sessionId: 'pi-session' }
    const search = { ...scope, query: 'src', limit: 20 }
    const diff = { ...scope, path: 'src/t.ts', staged: false }
    const signal = new AbortController().signal
    const results = [
      { matches: [{ path: 'src/t.ts' }], total: 1 },
      { staged: [], unstaged: [{ path: 'src/t.ts' }] },
      { files: [{ path: 'src/t.ts', patch: '+test' }], note: 'truncated' },
      { files: [], totalMatches: 0, totalFiles: 0, truncated: true },
    ]
    for (const result of results) core.fetch.mockResolvedValueOnce(Response.json({ ok: true, result }))
    expect(await searchRpc.workspaceSearch.call(core, search, signal)).toEqual(results[0])
    expect(await gitRpc.workspaceGitStatus.call(core, scope)).toEqual(results[1])
    expect(await gitRpc.workspaceGitDiff.call(core, diff)).toEqual(results[2])
    expect(await searchRpc.workspaceContent.call(core, search, signal)).toEqual(results[3])
    const headers = { 'Content-Type': 'application/json' }
    expect(core.fetch.mock.calls).toEqual([
      ['http://host.test/api/workspace/search', { method: 'POST', headers, body: JSON.stringify(search), signal }],
      ['http://host.test/api/workspace/git/status', { method: 'POST', headers, body: JSON.stringify(scope) }],
      ['http://host.test/api/workspace/git/diff', { method: 'POST', headers, body: JSON.stringify(diff) }],
      ['http://host.test/api/workspace/content', { method: 'POST', headers, body: JSON.stringify(search), signal }],
    ])
  })

  it('错误保留 Host 原因，不把无效响应当成干净的工作区', async () => {
    const core = gitCore()
    core.fetch.mockResolvedValueOnce(Response.json({ ok: false, error: 'not allowed' }, { status: 400 }))
      .mockResolvedValueOnce(Response.json({ ok: true, result: { staged: [] } }))
    await expect(searchRpc.workspaceSearch.call(core, { cwd: '/w', query: 'x' })).rejects.toThrow('not allowed')
    await expect(gitRpc.workspaceGitStatus.call(core, { cwd: '/w' })).rejects.toThrow()
  })
})
