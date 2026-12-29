import { feature } from './extensions'
import { queueAccess } from './queueAccess'
import { currentRuntime } from './runtimes'
import { canResumeWorktree, sessionInUse, workspaceCan, workspaceScope } from './workspace'
import { turnIsLive } from './turnStatus'
import type { ChatState } from './types'
import type { ExtensionsTab } from './typesPublic'

export function commandAccess(s: ChatState) {
  const info = currentRuntime(s)
  const status = s.guestIdentity ? 'guest'
    : !s.hostId || !s.runtimeHost ? 'pending'
    : s.runtimeHost !== s.hostId || (s.selectedHostId && s.selectedHostId !== s.hostId) ? 'stale'
    : !info ? 'unavailable'
    : s.conn !== 'ready' && s.conn !== 'busy' ? 'offline'
    : sessionInUse(s) ? 'occupied'
    : 'ready'
  const ready = status === 'ready'
  const loaded = !!s.sessionId && !s.historyLoading && !s.newSessionPending
  const session = ready && loaded
  const discovery = ready && s.sessionId && info?.capabilities.commands === true ? 'session' : 'none'
  const idleHistory = (ready || status === 'occupied') && loaded && !turnIsLive(s) && !s.compaction && !s.modelWriting && !s.historyLoadingMore
  const idle = ready && idleHistory
  const prompt = session && !s.compaction && !s.modelWriting && (!turnIsLive(s) || queueAccess(s).enqueue)
  return { status, ready, session, idle, idleHistory, prompt, discovery }
}

export function canManageExtensions(s: ChatState, tab: ExtensionsTab) {
  return !!feature(s, tab)
}

export function modeControl(s: ChatState) {
  if (commandAccess(s).session && !s.compaction) return feature(s, 'mode')
}

export function draftPermissionControl(s: ChatState) {
  if (!s.sessionId && commandAccess(s).ready && !s.newSessionPending && !s.historyLoading && !s.compaction) {
    return feature(s, 'mode')
  }
}

export function canCycleMode(s: ChatState) {
  return !!modeControl(s)
}

export function branchAccess(s: ChatState) {
  const access = commandAccess(s)
  const info = currentRuntime(s)
  const caps = info?.capabilities
  const status = s.sessions?.find(row => row.sessionId === s.sessionId)?.status
  // Cloning only needs a readable snapshot. All source edits require ownership.
  const canLeave = access.idleHistory && !!s.cwd && !s.historyLoadError && !s.pending?.length && !s.xaiRequests?.length &&
    !status?.busy && !status?.awaitingInput && status?.state !== 'awaiting' && status?.state !== 'active' &&
    !s.openAssistantId && s.historyWriteScope !== workspaceScope(s)
  const idle = canLeave && access.ready
  const fork = idle && caps?.fork === true
  const clone = canLeave && caps?.clone === true
  const files = idle && workspaceCan(s, 'gitWrite')
  const conversation = idle && caps?.rewindConversation === true
  const filesOnly = files && caps?.rewindFiles === true
  const all = files && caps?.rewindAll === true
  return {
    idle, canLeave, runtimeId: info?.id ?? '', fork, clone,
    tree: idle && caps?.branchTree === true,
    includesTurn: caps?.forkIncludesTurn === true,
    forkClones: clone && caps?.forkCommandClones === true,
    worktree: idle && canResumeWorktree(s),
    rewind: conversation || filesOnly || all,
    modes: { conversation_only: conversation, files_only: filesOnly, all },
  }
}

export function historyShortcut(s: ChatState) {
  const access = branchAccess(s)
  if (access.rewind) return 'rewind'
  if (access.fork) return 'fork'
  if (access.tree) return 'tree'
}
