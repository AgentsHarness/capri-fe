export type PaneTarget = {
  hostId?: string
  sessionId?: string
  cwd?: string
  draft?: boolean
  resume?: boolean
}

export function initialPaneView(target?: PaneTarget, hostId?: string) {
  if (!target || (target.hostId && target.hostId !== hostId)) return {}
  if (target.resume || target.draft) return { draftActive: true, emptyCwd: target.cwd }
  if (target.sessionId) return { sessionId: target.sessionId, cwd: target.cwd }
  return {}
}
