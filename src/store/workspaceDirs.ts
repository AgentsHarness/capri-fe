import type { SessionInfo, WorkspaceGroup } from '../api/types'

function toMs(v: string | number | undefined): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0
  if (typeof v === 'string') {
    const t = Date.parse(v)
    return Number.isFinite(t) ? t : 0
  }
  return 0
}

const WIN_VERBATIM = /^(?:\\\\\?\\|\/\/\?\/|\\\\\.\\|\/\/\.\/)/
const WIN_DRIVE = /^([a-zA-Z]):([\\/]|$)/

function normalizeWorkspaceCwd(raw: string): { display: string; key: string } {
  let p = raw.trim()
  let isWin = false
  if (WIN_VERBATIM.test(p)) {
    isWin = true
    const rest = p.slice(4)
    p = /^UNC[\\/]/i.test(rest) ? `\\\\${rest.slice(4)}` : rest
  }
  if (isWin || WIN_DRIVE.test(p) || p.startsWith('\\\\')) {
    isWin = true
    p = p.replaceAll('/', '\\')
    const unc = p.startsWith('\\\\')
    const body = (unc ? p.slice(2) : p).replace(/\\+/g, '\\').replace(/\\+$/, '')
    p = unc ? `\\\\${body}` : body
    if (/^[a-zA-Z]:$/.test(p)) p += '\\'
    if (WIN_DRIVE.test(p)) p = p[0].toUpperCase() + p.slice(1)
    return { display: p, key: p.toLowerCase() }
  }
  return { display: p, key: p }
}

/**
 * 空状态「工作目录」下拉的候选目录：按最近使用时间从新到旧排序。
 * 时间取目录里最近一条会话的 updatedAt（live 会话还看 status.lastActiveAt）。
 * 时间相同保持传入顺序；去重（Windows 下归一化 `\\?\` 与盘符/大小写差异）、去掉空串，截断到 `limit` 条。
 */
export function recentWorkspaceDirs(
  workspaces: WorkspaceGroup[],
  sessions: SessionInfo[],
  limit = 8,
): string[] {
  const byKey = new Map<string, { display: string; at: number; index: number }>()
  const push = (cwd: string | undefined, at: number) => {
    const raw = cwd?.trim()
    if (!raw) return
    const { display, key } = normalizeWorkspaceCwd(raw)
    if (!display) return
    const e = byKey.get(key)
    if (e) {
      if (at > e.at) {
        e.at = at
        e.display = display
      }
      return
    }
    byKey.set(key, { display, at, index: byKey.size })
  }
  for (const g of workspaces) {
    let at = 0
    for (const s of g.sessions) at = Math.max(at, toMs(s.updatedAt))
    push(g.cwd, at)
  }
  for (const s of sessions) push(s.cwd, Math.max(toMs(s.updatedAt), toMs(s.status?.lastActiveAt)))
  return [...byKey.values()]
    .sort((a, b) => b.at - a.at || a.index - b.index)
    .slice(0, limit)
    .map((entry) => entry.display)
}
