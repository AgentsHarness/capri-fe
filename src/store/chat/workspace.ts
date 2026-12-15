import type { WorkspaceCapabilities } from '../../api/types/events'
import { WORKSPACE_VERSION } from '../../api/types/session.generated'
import { runtime } from './globals'
import { activeRuntimeScope, currentRuntime } from './runtimes'
import type { ChatState } from './types'

type Feature = Exclude<keyof WorkspaceCapabilities, 'version'>

export function workspaceCwd(state: ChatState) {
  return state.sessionId ? state.cwd : state.emptyCwd
}

export function workspaceScope(state: ChatState) {
  return JSON.stringify([activeRuntimeScope(state), state.selectedHostId, state.workspaceEpoch, runtime.sessionSwitchGen, workspaceCwd(state)])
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

export function canReferenceFiles(state: ChatState) {
  return !!workspaceCwd(state) && workspaceCan(state, 'pathSearch') && currentRuntime(state)?.capabilities.fileReferences === true
}

export function canResumeWorktree(state: ChatState) {
  return !!state.sessionId && !!state.cwd && workspaceCan(state, 'gitWrite') && workspaceCan(state, 'worktree') &&
    currentRuntime(state)?.capabilities.worktreeResume === true
}
