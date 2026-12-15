import { CAPABILITY_SINCE, WORKSPACE_VERSION, type WorkspaceCapabilities } from '../../api/types/session.generated'
import { runtime } from './globals'
import { activeRuntimeScope, sessionCapability, viewRuntime } from './runtimes'
import type { ChatState } from './types'

type Feature = Exclude<keyof WorkspaceCapabilities, 'version'>

export function workspaceCwd(state: ChatState) {
  return state.sessionId ? state.cwd : state.emptyCwd
}

export function workspaceScope(state: ChatState) {
  return JSON.stringify([activeRuntimeScope(state), state.selectedHostId, state.workspaceEpoch, runtime.sessionSwitchGen, workspaceCwd(state)])
}

// Workspace v1 is negotiated independently of capabilityVersion (Compact).
// An absent catalog is legacy only after a completed device handshake.
export function workspaceMode(state: ChatState) {
  if (state.guestIdentity) return 'guest'
  if (!state.hostId || !state.runtimeHost) return 'pending'
  if (state.hostId !== state.runtimeHost || (state.selectedHostId && state.selectedHostId !== state.hostId)) return 'stale'
  if (state.workspace) return state.workspace.version >= WORKSPACE_VERSION ? 'host' : 'unsupported'
  return viewRuntime(state) === 'grok' ? 'legacy-native' : 'legacy-local'
}

export function workspaceCan(state: ChatState, feature: Feature): boolean {
  const mode = workspaceMode(state)
  if (mode === 'host') return state.workspace?.[feature] === true
  if (mode !== 'legacy-native' && mode !== 'legacy-local') return false
  if (feature === 'dirs' || feature === 'mkdir') return true
  if (feature === 'pathSearch') return sessionCapability(state, 'fileSearch')
  if (feature === 'gitRead') return sessionCapability(state, 'gitDiff')
  if (feature === 'contentSearch') return mode === 'legacy-native'
  return mode === 'legacy-native' && sessionCapability(state, 'gitDiff')
}

// @ inserts plain text. A composer can opt out of path references without
// disabling the device's search service for other views.
export function canReferenceFiles(state: ChatState) {
  const current = state.runtimes?.find((item) => item.id === viewRuntime(state))
  return workspaceCan(state, 'pathSearch') && current?.capabilities.fileReferences !== false &&
    current?.available !== false && (workspaceMode(state) === 'legacy-native' || !!workspaceCwd(state))
}

export function canResumeWorktree(state: ChatState) {
  const current = state.runtimes?.find((item) => item.id === viewRuntime(state))
  const standard = (current?.capabilityVersion ?? 0) >= CAPABILITY_SINCE.worktreeResume
  if (standard && workspaceMode(state) !== 'host') return false
  return !!state.sessionId && !!state.cwd && workspaceCan(state, 'gitWrite') && workspaceCan(state, 'worktree') &&
    (current?.capabilities.worktreeResume ?? (!standard && workspaceMode(state) === 'legacy-native'))
}
