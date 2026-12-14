import { sessionCapability, viewRuntime } from './runtimes'
import { turnIsLive } from './turnStatus'
import type { ChatState } from './types'
import type { ExtensionsTab } from './typesPublic'

// v1 governs Compact only, v2 adds models. Until v3 the native ACP backend
// supplied live announcements and separate skill/command lists.
export function commandAccess(s: ChatState) {
  const id = viewRuntime(s)
  const info = s.runtimes?.find((r) => r.id === id)
  const legacy = id === 'grok' && (info?.capabilityVersion ?? 0) < 3
  const status = s.guestIdentity ? 'guest'
    : !s.hostId || !s.runtimeHost ? 'pending'
    : s.runtimeHost !== s.hostId || (s.selectedHostId && s.selectedHostId !== s.hostId) ? 'stale'
    : !(info?.available ?? (legacy && !s.runtimes)) ? 'unavailable'
    : s.conn !== 'ready' && s.conn !== 'busy' ? 'offline'
    : 'ready'
  const ready = status === 'ready'
  const extensions = ready && (info?.capabilities.grokExtensions ?? legacy)
  const session = ready && !!s.sessionId && !s.historyLoading && !s.newSessionPending
  const declared = info?.capabilities.commands
  const discovery = !ready || !s.sessionId ? 'none' : declared === true ? 'session'
    : declared == null && legacy && extensions ? 'legacy' : 'none'
  const idle = session && !turnIsLive(s) && !s.compaction && !s.modelWriting && !s.historyLoadingMore
  const prompt = session && !s.compaction && !s.modelWriting && (!turnIsLive(s) || sessionCapability(s, 'followUp'))
  return { status, ready, session, idle, prompt, discovery, extensions }
}

export function canManageExtensions(s: ChatState, tab: ExtensionsTab) {
  const access = commandAccess(s)
  return access.extensions && (tab === 'plugins' || access.session)
}

export function canCycleMode(s: ChatState) {
  const access = commandAccess(s)
  return access.extensions && access.session && sessionCapability(s, 'permissions') && !s.compaction
}

export function historyShortcut(s: ChatState) {
  const access = commandAccess(s)
  if (!access.idle) return
  if (access.extensions) return 'rewind'
  if (sessionCapability(s, 'fork')) return 'fork'
}
