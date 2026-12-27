import { paneService } from '../paneScope'
import type { SessionInfo, WorkspaceGroup } from '../../api/types'

export function pruneSessionLists(
  sessions: SessionInfo[] | undefined,
  workspaces: WorkspaceGroup[] | undefined,
  sessionId: string,
) {
  const nextSessions = sessions?.filter(row => row.sessionId !== sessionId)
  const nextWorkspaces = workspaces?.flatMap(group => {
    const kept = group.sessions.filter(row => row.sessionId !== sessionId)
    if (kept.length === group.sessions.length) return [group]
    return kept.length > 0 ? [{ ...group, sessions: kept }] : []
  })
  return {
    ...(nextSessions ? { sessions: nextSessions } : {}),
    ...(nextWorkspaces ? { workspaces: nextWorkspaces } : {}),
  }
}

export function filterWorkspaceGroups(
  groups: WorkspaceGroup[],
  hidden: ReadonlySet<string> | undefined,
): WorkspaceGroup[] {
  if (!hidden?.size) return groups
  return groups.flatMap(group => {
    const kept = group.sessions.filter(row => !hidden.has(row.sessionId))
    if (kept.length === group.sessions.length) return [group]
    return kept.length > 0 ? [{ ...group, sessions: kept }] : []
  })
}

export const archiveMaskFor = paneService(() => {
  const byHost = new Map<string, Set<string>>()
  let revision = 0

  function keyOf(hostId?: string) {
    return hostId ?? ''
  }

  function markArchived(hostId: string | undefined, sessionId: string) {
    const key = keyOf(hostId)
    let set = byHost.get(key)
    if (!set) {
      set = new Set()
      byHost.set(key, set)
    }
    set.add(sessionId)
    revision++
  }

  function clearArchived(hostId: string | undefined, sessionId: string) {
    const key = keyOf(hostId)
    const set = byHost.get(key)
    if (!set?.delete(sessionId)) return false
    if (set.size === 0) byHost.delete(key)
    revision++
    return true
  }

  function hiddenFor(hostId: string | undefined): ReadonlySet<string> | undefined {
    return byHost.get(keyOf(hostId))
  }

  function reconcileLiveSessions(hostId: string | undefined, liveSessions: SessionInfo[], capturedRevision: number): boolean {
    if (capturedRevision !== revision) return false
    const set = byHost.get(keyOf(hostId))
    if (!set?.size) return false
    let restored = false
    for (const row of liveSessions) {
      if (set.delete(row.sessionId)) restored = true
    }
    if (set.size === 0) byHost.delete(keyOf(hostId))
    return restored
  }

  function clearHost(hostId?: string) {
    if (hostId === undefined) byHost.clear()
    else byHost.delete(keyOf(hostId))
    revision++
  }

  return {
    markArchived,
    clearArchived,
    hiddenFor,
    reconcileLiveSessions,
    clearHost,
    revision: () => revision,
  }
})
