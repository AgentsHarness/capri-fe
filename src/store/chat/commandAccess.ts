import { CAPABILITY_SINCE, PROTOCOL_SINCE, WORKSPACE_VERSION } from '../../api/types/session.generated'
import { extension, sessionExtension } from './extensions'
import { queueAccess } from './queueAccess'
import { viewRuntime } from './runtimes'
import { canResumeWorktree, workspaceCan, workspaceScope } from './workspace'
import { turnIsLive } from './turnStatus'
import type { ChatState } from './types'
import type { ExtensionsTab } from './typesPublic'

// v1 governs Compact only, v2 adds models. Until v3 the native ACP backend
// supplied live announcements and separate skill/command lists.
export function commandAccess(s: ChatState) {
  const id = viewRuntime(s)
  const info = s.runtimes?.find((r) => r.id === id)
  const legacy = id === 'grok' && (info?.capabilityVersion ?? 0) < CAPABILITY_SINCE.commands
  const status = s.guestIdentity ? 'guest'
    : !s.hostId || !s.runtimeHost ? 'pending'
    : s.runtimeHost !== s.hostId || (s.selectedHostId && s.selectedHostId !== s.hostId) ? 'stale'
    : !(info?.available ?? (legacy && !s.runtimes)) ? 'unavailable'
    : s.conn !== 'ready' && s.conn !== 'busy' ? 'offline'
    : 'ready'
  const ready = status === 'ready'
  const native = id === 'grok' || (info?.capabilityVersion ?? 0) < PROTOCOL_SINCE.providerPaths
  const extensions = ready && native && (info?.capabilities.grokExtensions ?? legacy)
  const nativeCommands = native && (extensions || Object.keys(info?.capabilities ?? {}).some(k => k.startsWith('grok.')))
  const session = ready && !!s.sessionId && !s.historyLoading && !s.newSessionPending
  const declared = info?.capabilities.commands
  const discovery = !ready || !s.sessionId ? 'none' : declared === true ? 'session'
    : declared == null && legacy && extensions ? 'legacy' : 'none'
  const idle = session && !turnIsLive(s) && !s.compaction && !s.modelWriting && !s.historyLoadingMore
  const prompt = session && !s.compaction && !s.modelWriting && (!turnIsLive(s) || queueAccess(s).enqueue)
  return { status, ready, session, idle, prompt, discovery, extensions, nativeCommands }
}

export function canManageExtensions(s: ChatState, tab: ExtensionsTab) {
  const access = commandAccess(s)
  return tab === 'plugins' ? extension(s, 'grok.plugins') : access.session && extension(s, `grok.${tab}`)
}

export function canCycleMode(s: ChatState) {
  return sessionExtension(s, 'grok.mode') && !s.compaction
}

// Version 5 is the first complete history contract. Older ACP catalogs
// describe the extension routes, older managed drivers opt in per action.
export function branchAccess(s: ChatState) {
  const access = commandAccess(s)
  const runtimeId = viewRuntime(s)
  const info = s.runtimes?.find(r => r.id === runtimeId)
  const caps = info?.capabilities
  const standard = (info?.capabilityVersion ?? 0) >= CAPABILITY_SINCE.fork
  const legacy = !standard && runtimeId === 'grok' && access.extensions
  const status = s.sessions?.find(row => row.sessionId === s.sessionId)?.status
  const idle = access.idle && !!s.cwd && !s.historyLoadError && !s.pending?.length && !s.xaiRequests?.length &&
    !status?.busy && !status?.awaitingInput && status?.state !== 'awaiting' && status?.state !== 'active' &&
    !s.openAssistantId && s.historyWriteScope !== workspaceScope(s)
  const fork = idle && (caps?.fork ?? legacy)
  const clone = idle && (caps?.clone ?? (legacy && caps?.fork !== false))
  const files = idle && (!standard || (s.workspace?.version ?? 0) >= WORKSPACE_VERSION) && workspaceCan(s, 'gitWrite')
  const conversation = idle && (standard || legacy) && (caps?.rewindConversation ?? legacy)
  const filesOnly = files && standard && caps?.rewindFiles === true
  const all = files && (standard || legacy) && (caps?.rewindAll ?? legacy)
  return {
    idle, legacy, standard, runtimeId, fork, clone,
    tree: idle && caps?.branchTree === true,
    includesTurn: caps?.forkIncludesTurn ?? legacy,
    forkClones: clone && (caps?.forkCommandClones ?? legacy),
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
