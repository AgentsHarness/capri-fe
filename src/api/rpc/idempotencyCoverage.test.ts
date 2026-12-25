import { describe, expect, it } from 'vitest'
import { SESSION_PATH } from '../types/session.generated'
import { providerClients } from './providers'
import { native } from './native'
import type { TransportCore } from '../transport'

/**
 * RPC mutation 的静态覆盖检查（v3 relay 幂等）。
 *
 * 目标不是跑实现，而是守住「新增写操作必须带 Idempotency-Key」：每个
 * `/api/...` 端点字面量都必须被显式归类；归类为 mutation 的端点，其
 * POST 调用点必须在调用窗口里传 `idempotencyKey`。只读 POST / hub 管理
 * 端点进白名单——它们不经 host relay（或大响应不该进幂等缓存）。
 *
 * 归类是刻意的：新增端点没归类会让本文件变红，逼着作者想清楚它的语义。
 */

/** 只读 POST：不发键（避免把会话/历史/列表这类大响应写进幂等缓存）。 */
const READ_ONLY = new Set([
  '/api/extensions/pi/session/read',
  '/api/extensions/pi/mcp/list',
  '/api/session/catalog/mcp/list',
  '/api/session/catalog/plugins/list',
  '/api/session/catalog/skills/list',
  '/api/session/catalog/agents/list',
  '/api/session/catalog/hooks/list',
  '/api/session/catalog/workflows/list',
  '/api/session/catalog/changes',
  '/api/session/catalog/permissions/list',
  '/api/session/catalog/inbox/list',
  '/api/session/catalog/settings/read',
  '/api/extensions/pi/skills/list',
  '/api/extensions/grok/fs/read-file',
  '/api/extensions/dsh/share/read',
  '/api/extensions/grok/changes',
  '/api/extensions/grok/terminal',
  '/api/extensions/pi/plugins/list',
  '/api/extensions/dsh/documents/read',
  '/api/extensions/dsh/schedule/read',
  '/api/extensions/dsh/sidechat/read',
  '/api/extensions/dsh/terminal/read',
  '/api/extensions/codex/files/read',
  '/api/extensions/codex/processes/read',
  '/api/extensions/codex/realtime/read',
  '/api/extensions/codex/context/read',
  '/api/extensions/codex/memory/read',
  '/api/extensions/codex/submissions/read',
  '/api/extensions/codex/turns/read',
  '/api/session/archived',
  '/api/session/search',
  '/api/extensions/grok/btw',
  '/api/extensions/grok/models/list',
  '/api/git-info',
  '/api/git/stash/list',
  '/api/git/state',
  '/api/host/goal/status',
  '/api/extensions/grok/hooks/list',
  '/api/host/detect-runtime',
  '/api/local/dirs',
  '/api/extensions/grok/mcp/list',
  '/api/extensions/grok/memory/list',
  '/api/extensions/grok/models/filters',
  '/api/queue/status',
  '/api/runtime-models',
  '/api/runtime-modes',
  '/api/extensions/dsh/skills/list',
  '/api/extensions/dsh/mcp/list',
  '/api/extensions/dsh/agents/list',
  '/api/extensions/dsh/plugins/list',
  '/api/extensions/dsh/workflows/list',
  '/api/extensions/codex/skills/list',
  '/api/extensions/codex/plugins/list',
  '/api/extensions/codex/hooks/list',
  '/api/extensions/codex/mcp/list',
  '/api/extensions/dsh/team',
  '/api/session/activity',
  '/api/session/commands',
  '/api/workspace/search',
  '/api/workspace/file',
  '/api/workspace/git/status',
  '/api/workspace/git/diff',
  '/api/session-info',
  '/api/extensions/grok/plan',
  '/api/session-state',
  '/api/session-stats',
  '/api/session-summaries/workspace-list',
  '/api/session-summaries/workspace-list-recent',
  '/api/session-updates',
  '/api/session/info',
  '/api/extensions/grok/session/search',
  '/api/session/usage',
  '/api/sessions',
  '/api/stats',
  '/api/git/log',
  '/api/workspace/content',
  '/api/workspace/git/files',
  '/api/workspace/git/diffs',
  '/api/workspace/git/branches',
  '/api/extensions/grok/skills/list',
  '/api/task-output',
  '/api/extensions/grok/workflows/list',
])

/** hub 管理端点：不经 host relay，host 的幂等中间件看不到这些请求。 */
const HUB_ONLY = new Set([
  '/api/guest-tokens/create',
  '/api/guest-tokens/delete',
  '/api/guest-tokens/refresh',
  '/api/guest-tokens/sessions/add',
  '/api/guest-tokens/sessions/remove',
  '/api/guest-tokens/update',
  '/api/me/token',
  '/api/users/create',
  '/api/users/delete',
  '/api/users/reset',
])

/** GET / 非 POST 端点（出现在这里只是为了归类完整）。 */
const NON_POST = new Set(['/api/extensions/grok/agents', '/api/extensions/grok/plugins', '/api/host/performance', '/api/host/magpie/usage', '/api/hosts', '/api/runtimes', '/api/session-overview', '/api/status'])

/** 写操作和通过原请求键查询的回执：POST 调用点必须带 idempotencyKey。 */
const MUTATIONS = new Set([
  '/api/extensions/dsh/share/manage',
  '/api/extensions/grok/terminal/manage',
  '/api/extensions/pi/mcp/manage',
  '/api/extensions/pi/packages/manage',
  '/api/session/catalog/mcp/manage',
  '/api/session/catalog/plugins/manage',
  '/api/session/catalog/skills/manage',
  '/api/session/catalog/hooks/manage',
  '/api/session/catalog/permissions/manage',
  '/api/session/catalog/inbox/manage',
  '/api/extensions/pi/session/abort-retry',
  '/api/extensions/dsh/schedule/manage',
  '/api/extensions/dsh/sidechat/manage',
  '/api/extensions/dsh/terminal/manage',
  '/api/extensions/codex/files/watch',
  '/api/extensions/codex/processes/input',
  '/api/extensions/codex/realtime/manage',
  '/api/extensions/codex/turns/sample',
  '/api/extensions/codex/turns/manage',
  '/api/extensions/codex/hooks/manage',
  '/api/extensions/codex/mcp/manage',
  '/api/extensions/codex/memory/manage',
  '/api/extensions/codex/submissions/manage',
  '/api/extensions/dsh/mcp/manage',
  '/api/session/archive',
  '/api/subagent/message',
  '/api/workspace/git/stage',
  '/api/workspace/git/unstage',
  '/api/workspace/git/discard',
  '/api/workspace/git/commit',
  '/api/workspace/git/checkout',
  '/api/workspace/git/stash',
  '/api/workspace/git/stage-hunk',
  '/api/workspace/git/worktree/create',
  '/api/extensions/grok/restart',
  '/api/extensions/grok/agents/default',
  '/api/extensions/grok/agents/toggle',
  '/api/cancel',
  '/api/client-response',
  '/api/session/compact',
  '/api/session/branch',
  '/api/session/rewind',
  '/api/extensions/grok/models/upsert',
  '/api/extensions/grok/models/delete',
  '/api/git/branch/create',
  '/api/git/branch/delete',
  '/api/git/fetch',
  '/api/git/init',
  '/api/git/pull',
  '/api/git/push',
  '/api/git/stash/drop',
  '/api/git/stash/pop',
  '/api/git/worktree/resume-session',
  '/api/host/goal/clear',
  '/api/host/goal/pause',
  '/api/host/goal/resume',
  '/api/host/goal/set',
  '/api/extensions/grok/hooks/action',
  '/api/host/config',
  '/api/interject',
  '/api/local/mkdir',
  '/api/extensions/grok/mcp/toggle',
  '/api/extensions/codex/skills/toggle',
  '/api/extensions/grok/mcp/toggle-tool',
  '/api/extensions/grok/memory/dream',
  '/api/extensions/grok/memory/flush',
  '/api/extensions/grok/memory/forget',
  '/api/extensions/grok/memory/rewrite',
  '/api/extensions/grok/memory/toggle',
  '/api/extensions/grok/mode/reset',
  '/api/extensions/grok/personas',
  '/api/extensions/grok/personas/delete',
  '/api/prompt',
  '/api/prompt/status',
  '/api/queue/clear',
  '/api/queue/edit',
  '/api/queue/hold-edit',
  '/api/queue/interject',
  '/api/queue/release-edit',
  '/api/queue/remove',
  '/api/queue/reorder',
  '/api/extensions/grok/recap',
  '/api/extensions/grok/scheduler/delete',
  '/api/session',
  '/api/session-close',
  '/api/session-delete',
  '/api/session-load',
  '/api/session-rename',
  '/api/session-resume',
  '/api/extensions/grok/models/set-default',
  '/api/extensions/grok/mode/set',
  '/api/set-model',
  '/api/session/set-mode',
  '/api/extensions/dsh/team/update',
  '/api/extensions/grok/models/set-filters',
  '/api/extensions/grok/settings',
  '/api/extensions/grok/skills/toggle',
  '/api/subagent-cancel',
  '/api/task-kill',
  '/api/terminal/background',
  '/api/extensions/grok/mode/toggle-plan',
])

const KNOWN = new Set([...READ_ONLY, ...HUB_ONLY, ...NON_POST, ...MUTATIONS])

/**
 * 源码按原文读入（Vite `?raw`）：本测试只做静态扫描，不执行被扫模块。
 * 递归覆盖公共和驱动专属 RPC 目录，另加目录创建和设备配置入口。
 */
const SOURCES = Object.entries(
  import.meta.glob(['./**/*.ts', '../localFs.ts', '../hostSettings.ts'], {
    query: '?raw',
    import: 'default',
    eager: true,
  }) as Record<string, string>,
).filter(
  ([file]) =>
    !file.endsWith('.test.ts') &&
    !file.endsWith('/core.ts') &&
    !file.endsWith('/mixins.ts'),
)

/** 端点字面量到调用窗口（到本方法后的第一个空行，防跨方法误判）。 */
function callWindow(src: string, at: number): string {
  const blank = src.indexOf('\n\n', at)
  const end = blank === -1 || blank > at + 900 ? at + 900 : blank
  return src.slice(at, end)
}

/** 这个字面量是否处在一个 POST 调用里（直接 fetch 或 POST-only helper）。 */
function isPostCallSite(src: string, at: number): boolean {
  const before = src.slice(Math.max(0, at - 200), at)
  const helperRe =
    /\b(?:postResult|postGitEndpoint|postJsonRpc|postJson|postLocalFs)\s*(?:<[^()]*>)?\(/g
  // 取离字面量最近的那个 helper：窗口里可能还含上一个已闭合的调用。
  let helper: RegExpExecArray | null = null
  for (const m of before.matchAll(helperRe)) helper = m
  if (helper) {
    // helper 名与字面量之间不能已经闭合（否则是上一个调用）。
    const tail = before.slice((helper.index ?? 0) + helper[0].length)
    if (!tail.includes(')')) return true
  }
  return /method:\s*'POST'/.test(callWindow(src, at))
}

type Occurrence = { file: string; path: string; at: number; window: string; post: boolean }

const occurrences: Occurrence[] = []
for (const [file, source] of SOURCES) {
  // Resolve generated constants before measuring call windows.
  const src = source.replace(/\bSESSION_PATH\.(\w+)/g,
    (_, key: keyof typeof SESSION_PATH) => JSON.stringify(SESSION_PATH[key]))
  for (const m of src.matchAll(/['"](\/api\/[^'"]+)['"]/g)) {
    const path = m[1].split('?')[0] ?? ''
    const at = m.index ?? 0
    occurrences.push({ file, path, at, window: callWindow(src, at), post: isPostCallSite(src, at) })
  }
}

describe('RPC mutation 幂等键静态覆盖', () => {
  it('标准 RPC 直接使用生成的路径，避免与 Host 的路由定义分叉', () => {
    const standard = new Set<string>(Object.values(SESSION_PATH))
    const duplicates: string[] = []
    for (const [file, source] of SOURCES) {
      for (const [, path] of source.matchAll(/['"](\/api\/[^'"]+)['"]/g)) {
        if (standard.has(path) || path.startsWith(SESSION_PATH.WorkspaceGit)) duplicates.push(`${file}: ${path}`)
      }
    }
    expect(duplicates).toEqual([])
  })

  it('每个端点字面量都已归类（新增 mutation 必须进 MUTATIONS 并带键）', () => {
    const unknown = occurrences
      .filter((o) => !KNOWN.has(o.path))
      .map((o) => `${o.file}: ${o.path}`)
    expect(unknown).toEqual([])
  })

  it('归类里的每个端点都仍被代码引用（删端点时同步清名单）', () => {
    const seen = new Set(occurrences.map((o) => o.path))
    expect([...KNOWN].filter((p) => !seen.has(p))).toEqual([])
  })

  it('每个 mutation 的 POST 调用点都传了 idempotencyKey', () => {
    const missing = occurrences
      .filter((o) => o.post && MUTATIONS.has(o.path) && !o.window.includes('idempotencyKey'))
      .map((o) => `${o.file}: ${o.path}`)
    expect(missing).toEqual([])
  })

  it('每个 mutation 至少有一个带键的 POST 调用点', async () => {
    const keyed = new Set(
      occurrences
        .filter((o) => o.post && MUTATIONS.has(o.path) && o.window.includes('idempotencyKey'))
        .map((o) => o.path),
    )
    // Shared operation factories bind paths outside the postResult call.
    // Exercise every bound operation and MCP method against the HTTP boundary.
    const target = { sessionId: 'owned', cwd: '/repo' }
    const clients = providerClients({
      url: path => path,
      async fetch(path, init, opts) {
        expect(init?.method).toBe('POST')
        expect(JSON.parse(String(init?.body)).sessionId).toBe(target.sessionId)
        if (MUTATIONS.has(path)) {
          expect(opts?.idempotencyKey, path).toBeTruthy()
          keyed.add(path)
        } else {
          expect(READ_ONLY.has(path), path).toBe(true)
          expect(opts?.idempotencyKey, path).toBeUndefined()
        }
        return Response.json({ ok: true, result: {} })
      },
    } as TransportCore)
    for (const action of Object.values(native)) {
      const provider = action.key.split('.')[0] as keyof typeof clients
      const client = clients[provider]
      if (!('native' in client)) throw new Error(`Missing native handler for ${action.key}`)
      await client.native(action, target, {})
    }
    for (const provider of [clients.catalog, clients.codex, clients.dsh, clients.pi]) {
      await provider.changeMcp(target, { action: 'toggle', name: 'fixture', enabled: false })
    }
    expect([...MUTATIONS].filter((p) => !keyed.has(p))).toEqual([])
  })

  it('只读 / hub 端点不发幂等键', () => {
    const keyed = occurrences
      .filter(
        (o) => (READ_ONLY.has(o.path) || HUB_ONLY.has(o.path)) && o.window.includes('idempotencyKey'),
      )
      .map((o) => `${o.file}: ${o.path}`)
    expect(keyed).toEqual([])
  })
})
