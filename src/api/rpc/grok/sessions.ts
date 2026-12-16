import { SESSION_PATH } from '../../types/session.generated'
import type { TransportCore } from '../../transport'
import { postResult, unwrapExtResult } from '../core'
import { newIdempotencyKey } from '../../idempotency'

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
}
