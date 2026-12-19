import type { SessionInfo, WorkspaceGroup } from '../api/types'

function toMs(v: string | number | undefined): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0
  if (typeof v === 'string') {
    const t = Date.parse(v)
    return Number.isFinite(t) ? t : 0
  }
  return 0
}

/**
 * 空状态「工作目录」下拉的候选目录：按最近使用时间从新到旧排序。
 * 时间取目录里最近一条会话的 updatedAt（live 会话还看 status.lastActiveAt）。
 * 时间相同保持传入顺序；去重、去掉空串，截断到 `limit` 条。
 */
export function recentWorkspaceDirs(
  workspaces: WorkspaceGroup[],
  sessions: SessionInfo[],
  limit = 8,
): string[] {
  const byCwd = new Map<string, { at: number; index: number }>()
  const push = (cwd: string | undefined, at: number) => {
    const p = cwd?.trim()
    if (!p) return
    const e = byCwd.get(p)
    if (e) {
      if (at > e.at) e.at = at
      return
    }
    byCwd.set(p, { at, index: byCwd.size })
  }
  for (const g of workspaces) {
    let at = 0
    for (const s of g.sessions) at = Math.max(at, toMs(s.updatedAt))
    push(g.cwd, at)
  }
  for (const s of sessions) push(s.cwd, Math.max(toMs(s.updatedAt), toMs(s.status?.lastActiveAt)))
  return [...byCwd.entries()]
    .sort(([, a], [, b]) => b.at - a.at || a.index - b.index)
    .slice(0, limit)
    .map(([cwd]) => cwd)
}
