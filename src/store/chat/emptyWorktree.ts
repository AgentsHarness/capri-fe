import { transport } from '../../api/client'

/** 从 CreateWorktreeResponse（creating / exists）里取 worktree 路径。 */
export function worktreePathFromCreate(raw: unknown): string | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const o = raw as Record<string, unknown>
  for (const key of ['worktreePath', 'worktree_path']) {
    const v = o[key]
    if (typeof v === 'string' && v.trim()) return v
  }
  return undefined
}

/** 建 worktree 并返回它的路径；响应缺路径时抛错（调用方渲染错误行）。 */
export async function createEmptyStateWorktree(opts: {
  sourcePath: string
  label?: string
  local?: boolean
  idempotencyKey: string
}): Promise<string> {
  const { sourcePath, label, idempotencyKey } = opts
  const raw = opts.local
    ? await transport.workspaceWorktreeCreate({ cwd: sourcePath, label, idempotencyKey })
    : await transport.gitWorktreeCreate({ sourcePath, ...(label ? { label } : {}), copyMode: 'dirty', idempotencyKey })
  const path = worktreePathFromCreate(raw)
  if (!path) throw new Error('响应缺少 worktree 路径')
  return path
}
