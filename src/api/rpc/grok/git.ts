import { SESSION_PATH } from '../../types/session.generated'
import type { TransportCore } from '../../transport'
import { postResult, unwrapExtResult } from '../core'
import { idempotentBody, newIdempotencyKey } from '../../idempotency'

export const gitRpc = {
  async gitCheckoutCommit(this: TransportCore, opts: {
    cwd?: string
    commit: string
    stashIfDirty?: boolean
    /** 幂等键：同一次 checkout 重试复用。 */
    idempotencyKey?: string
  }): Promise<unknown> {
    const { body, idempotencyKey } = idempotentBody(opts)
    return unwrapExtResult(await postResult(this, SESSION_PATH.GrokGitCheckoutCommit, body, { idempotencyKey }))
  },

  async gitCheckoutSessionHead(this: TransportCore, opts: {
    cwd?: string
    stashIfDirty?: boolean
    /** 幂等键：同一次 checkout 重试复用。 */
    idempotencyKey?: string
  }): Promise<unknown> {
    const { body, idempotencyKey } = idempotentBody(opts)
    return unwrapExtResult(await postResult(this, SESSION_PATH.GrokGitCheckoutSessionHead, body, { idempotencyKey }))
  },

  async gitCurrentCommit(this: TransportCore, opts: { cwd?: string } = {}): Promise<unknown> {
    return unwrapExtResult(await postResult(this, SESSION_PATH.GrokGitCurrentCommit, opts))
  },

  async gitWorktreeRemove(this: TransportCore, opts: {
    worktreePath?: string
    idOrPath?: string
    force?: boolean
    dryRun?: boolean
    /** 幂等键：同一次删除重试复用。 */
    idempotencyKey?: string
  }): Promise<unknown> {
    const { idempotencyKey, ...params } = opts
    const body: Record<string, unknown> = {
      ...(params.worktreePath ? { worktreePath: params.worktreePath } : {}),
      ...(params.idOrPath ? { idOrPath: params.idOrPath } : {}),
      ...(params.force !== undefined ? { force: params.force } : {}),
      ...(params.dryRun !== undefined ? { dryRun: params.dryRun } : {}),
    }
    return unwrapExtResult(
      await postResult(this, SESSION_PATH.GrokGitWorktreeRemove, body, {
        idempotencyKey: idempotencyKey ?? newIdempotencyKey(),
      }),
    )
  },

  async gitWorktreeApply(this: TransportCore, opts: { worktreePath: string; mode?: string; idempotencyKey?: string }): Promise<unknown> {
    const { body, idempotencyKey } = idempotentBody(opts)
    return unwrapExtResult(await postResult(this, SESSION_PATH.GrokGitWorktreeApply, body, { idempotencyKey }))
  },

  async gitWorktreeCreateFromWorktree(this: TransportCore, opts: {
    sourceWorktreePath: string
    newSessionId: string
    copyMode?: string
    gitRef?: string
    worktreeType?: string
    label?: string
    /** 幂等键：同一次建 worktree 重试复用。 */
    idempotencyKey?: string
  }): Promise<unknown> {
    const { body, idempotencyKey } = idempotentBody(opts)
    return unwrapExtResult(await postResult(this, SESSION_PATH.GrokGitWorktreeCreateFromWorktree, body, { idempotencyKey }))
  },

  async gitWorktreeCreateFromWorktreeSync(this: TransportCore, opts: {
    sourceWorktreePath: string
    newSessionId: string
    copyMode?: string
    gitRef?: string
    worktreeType?: string
    label?: string
    /** 幂等键：同一次建 worktree 重试复用。 */
    idempotencyKey?: string
  }): Promise<unknown> {
    const { body, idempotencyKey } = idempotentBody(opts)
    return unwrapExtResult(await postResult(this, SESSION_PATH.GrokGitWorktreeCreateFromWorktreeSync, body, { idempotencyKey }))
  },

  async gitWorktreeList(this: TransportCore, opts: {
    repo?: string
    type?: string[]
    includeAll?: boolean
  } = {}): Promise<unknown> {
    const body: Record<string, unknown> = {}
    if (opts.repo) body.repo = opts.repo
    if (opts.type && opts.type.length > 0) body.type = opts.type
    if (opts.includeAll === true) body.includeAll = true
    return unwrapExtResult(await postResult(this, SESSION_PATH.GrokGitWorktreeList, body))
  },

  async gitWorktreeShow(this: TransportCore, opts: { idOrPath: string }): Promise<unknown> {
    return unwrapExtResult(await postResult(this, SESSION_PATH.GrokGitWorktreeShow, opts))
  },

  async gitWorktreeGc(this: TransportCore, opts: { dryRun?: boolean; maxAge?: string; force?: boolean; idempotencyKey?: string } = {}): Promise<unknown> {
    const { idempotencyKey, ...params } = opts
    const body: Record<string, unknown> = {}
    if (params.dryRun !== undefined) body.dryRun = params.dryRun
    if (params.maxAge) body.maxAge = params.maxAge
    if (params.force !== undefined) body.force = params.force
    return unwrapExtResult(
      await postResult(this, SESSION_PATH.GrokGitWorktreeGC, body, {
        idempotencyKey: idempotencyKey ?? newIdempotencyKey(),
      }),
    )
  },

  async gitWorktreeDbStats(this: TransportCore): Promise<unknown> {
    return unwrapExtResult(await postResult(this, SESSION_PATH.GrokGitWorktreeDBStats, {}))
  },

  async gitWorktreeDbRebuild(this: TransportCore, idempotencyKey?: string): Promise<unknown> {
    return unwrapExtResult(
      await postResult(this, SESSION_PATH.GrokGitWorktreeDBRebuild, {}, {
        idempotencyKey: idempotencyKey ?? newIdempotencyKey(),
      }),
    )
  },

  async gitWorktreeDbPath(this: TransportCore): Promise<unknown> {
    return unwrapExtResult(await postResult(this, SESSION_PATH.GrokGitWorktreeDBPath, {}))
  },
}
