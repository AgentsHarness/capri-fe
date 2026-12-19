import type { WorkspaceCapabilities } from '../../api/types/events'
import { WORKSPACE_VERSION } from '../../api/types/session.generated'
import { globalsFor } from './globals'
import { activeRuntimeScope, currentRuntime } from './runtimes'
import type { ChatState, SetState } from './types'

type Feature = Exclude<keyof WorkspaceCapabilities, 'version'>

export function workspaceCwd(state: ChatState) {
  return state.sessionId ? state.cwd : state.emptyCwd
}

export function workspaceScope(state: ChatState) {
  const { runtime } = globalsFor(state)
  return JSON.stringify([activeRuntimeScope(state), state.selectedHostId, state.workspaceEpoch, runtime.sessionSwitchGen, workspaceCwd(state)])
}

// Access is negotiated on first attachment. Reopening even the same session
// starts a new generation and lets the runtime confirm ownership again.
export function sessionInUse(state: ChatState) {
  return !!state.sessionId && state.sessionInUseScope != null && state.sessionInUseScope === workspaceScope(state)
}

export function markSessionInUse(state: ChatState, set: SetState, error: unknown) {
  if (!state.sessionId || !error || typeof error !== 'object' || !('code' in error) || error.code !== 'session_in_use') return false
  if (!sessionInUse(state)) set({ sessionInUseScope: workspaceScope(state) })
  return true
}

// Device grants are independent of the session runtime.
export function workspaceMode(state: ChatState) {
  if (state.guestIdentity) return 'guest'
  if (!state.hostId || !state.runtimeHost) return 'pending'
  if (state.hostId !== state.runtimeHost || (state.selectedHostId && state.selectedHostId !== state.hostId)) return 'stale'
  return state.workspace && state.workspace.version >= WORKSPACE_VERSION ? 'host' : 'unsupported'
}

export function workspaceCan(state: ChatState, feature: Feature): boolean {
  return workspaceMode(state) === 'host' && state.workspace?.[feature] === true
}

export function workspaceFileContext(state: ChatState) {
  const { hostId, sessionId, cwd, homeDir } = state
  if (!hostId || !sessionId || !cwd || state.historyLoading || !workspaceCan(state, 'filePreview')) return
  return { hostId, sessionId, cwd, homeDir, fileBrowse: state.workspace?.fileBrowse, scope: workspaceScope(state) }
}

export function canReferenceFiles(state: ChatState) {
  return !!workspaceCwd(state) && workspaceCan(state, 'pathSearch') && currentRuntime(state)?.capabilities.fileReferences === true
}

export function canResumeWorktree(state: ChatState) {
  return !!state.sessionId && !!state.cwd && workspaceCan(state, 'gitWrite') && workspaceCan(state, 'worktree') &&
    currentRuntime(state)?.capabilities.worktreeResume === true
}
