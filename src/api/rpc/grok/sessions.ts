import { SESSION_PATH } from '../../types/session.generated'
import type { TransportCore } from '../../transport'
import { postResult, unwrapExtResult } from '../core'
import { idempotentBody, newIdempotencyKey } from '../../idempotency'

export const sessionsRpc = {
  /**
   * plan 模式的 plan.md 正文（host 直读 agent 写在会话目录里的同一个文件，
   * TUI /view-plan 的数据源）。没有 plan 时返回空串。
   */
  async sessionPlan(this: TransportCore, sessionId: string, cwd: string): Promise<string> {
    const res = await this.fetch(this.url(SESSION_PATH.GrokPlan), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, cwd }),
    })
    const data = await res.json()
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `session plan failed (${res.status})`)
    }
    return typeof data.content === 'string' ? data.content : ''
  },

  async recap(this: TransportCore, auto: boolean, sessionId: string, idempotencyKey?: string) {
    const res = await this.fetch(this.url(SESSION_PATH.GrokRecap), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        auto,
        sessionId,
      }),
    }, { idempotencyKey: idempotencyKey ?? newIdempotencyKey() })
    const data = await res.json()
    if (!res.ok || data.ok === false) throw new Error(data.error || 'recap failed')
    return data
  },

  async schedulerDelete(this: TransportCore, sessionId: string, taskId: string, idempotencyKey?: string) {
    const res = await this.fetch(this.url(SESSION_PATH.GrokSchedulerDelete), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, taskId }),
    }, { idempotencyKey: idempotencyKey ?? newIdempotencyKey() })
    const data = await res.json()
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || 'scheduler delete failed')
    }
    return data
  },

  async sessionImport(this: TransportCore, opts: {
    cwd: string
    state?: Record<string, unknown>
    updates?: unknown[]
    /** 幂等键：同一次导入重试复用。 */
    idempotencyKey?: string
  }): Promise<unknown> {
    const { body, idempotencyKey } = idempotentBody(opts)
    if (opts.updates && opts.updates.length === 0) delete body.updates
    return unwrapExtResult(await postResult(this, SESSION_PATH.GrokSessionImport, body, { idempotencyKey }))
  },

  async sessionRepair(this: TransportCore, opts: { dryRun?: boolean; idempotencyKey?: string } = {}): Promise<unknown> {
    const { body, idempotencyKey } = idempotentBody(opts)
    return unwrapExtResult(await postResult(this, SESSION_PATH.GrokSessionRepair, body, { idempotencyKey }))
  },

  async sessionRehydrate(this: TransportCore, opts: {
    sourceCwd: string
    repoRoot: string
    worktreePath?: string
    /** 幂等键：同一次 rehydrate 重试复用。 */
    idempotencyKey?: string
  }): Promise<unknown> {
    const { body, idempotencyKey } = idempotentBody(opts)
    return unwrapExtResult(await postResult(this, SESSION_PATH.GrokSessionRehydrate, body, { idempotencyKey }))
  },

  async sessionUpdateMcpServers(this: TransportCore, opts: { mcpServers: unknown[]; idempotencyKey?: string }): Promise<unknown> {
    const { body, idempotencyKey } = idempotentBody(opts)
    return unwrapExtResult(await postResult(this, SESSION_PATH.GrokSessionUpdateMCPServers, body, { idempotencyKey }))
  },

  async sessionAddLocalWorkspace(this: TransportCore, opts: { meta?: Record<string, unknown>; idempotencyKey?: string } = {}): Promise<unknown> {
    const { body, idempotencyKey } = idempotentBody(opts)
    return unwrapExtResult(await postResult(this, SESSION_PATH.GrokSessionAddLocalWorkspace, body, { idempotencyKey }))
  },

  async sessionResolveWorktreeResume(this: TransportCore, opts: { cwd: string }): Promise<unknown> {
    return unwrapExtResult(await postResult(this, SESSION_PATH.GrokSessionResolveWorktreeResume, opts))
  },

  async sessionSearch(this: TransportCore, opts: {
    query: string
    cwd?: string
    limit?: number
    offset?: number
    includeContent?: boolean
  }): Promise<unknown> {
    // Agent hard-validates the paging window (session_search.rs
    // validate_search_window, 2026-08 sync): limit 1..=100, offset <=
    // 1000 — out-of-range returns invalid_params. Clamp here so every
    // caller stays on the safe side.
    const body: Record<string, unknown> = { query: opts.query }
    if (opts.cwd) body.cwd = opts.cwd
    if (opts.limit !== undefined) {
      body.limit = Math.min(Math.max(1, Math.floor(opts.limit)), 100)
    }
    if (opts.offset !== undefined) {
      body.offset = Math.max(0, Math.min(Math.floor(opts.offset), 1000))
    }
    if (opts.includeContent !== undefined) body.includeContent = opts.includeContent
    return unwrapExtResult(await postResult(this, SESSION_PATH.GrokSessionSearch, body))
  },

  async sessionShare(this: TransportCore, opts: { sessionId: string; idempotencyKey?: string }): Promise<unknown> {
    const { body, idempotencyKey } = idempotentBody(opts)
    return unwrapExtResult(await postResult(this, SESSION_PATH.GrokSessionShare, body, { idempotencyKey }))
  },

  async sessionsListExt(this: TransportCore): Promise<unknown> {
    return unwrapExtResult(await postResult(this, SESSION_PATH.GrokSessionsList, {}))
  },

  async sessionSummariesSessionList(this: TransportCore, opts: { workspaceDirectory: string }): Promise<unknown> {
    return unwrapExtResult(await postResult(this, SESSION_PATH.GrokSessionSummariesSessionList, opts))
  },

  async workspacesList(this: TransportCore, opts: {
    pageSize?: number
    pageToken?: string
    query?: string
    kind?: string
  } = {}): Promise<unknown> {
    const body: Record<string, unknown> = {}
    if (opts.pageSize !== undefined) body.pageSize = opts.pageSize
    if (opts.pageToken !== undefined && opts.pageToken !== '') body.pageToken = opts.pageToken
    if (opts.query !== undefined && opts.query !== '') body.query = opts.query
    if (opts.kind !== undefined && opts.kind !== '') body.kind = opts.kind
    return unwrapExtResult(await postResult(this, SESSION_PATH.GrokWorkspacesList, body))
  },

  async promptHistory(this: TransportCore, opts: { cwd?: string; sessionId?: string } = {}): Promise<unknown> {
    const body: Record<string, unknown> = {}
    if (opts.cwd) body.cwd = opts.cwd
    if (opts.sessionId) body.sessionId = opts.sessionId
    return unwrapExtResult(await postResult(this, SESSION_PATH.GrokPromptHistory, body))
  },
}
