import type { ChatState } from './types'
import { workspaceScope } from './workspace'

// Resume and live notifications can carry just the selected preset. The menu
// still needs the runtime's current choices before allowing any writes.
export function runtimeModeSnapshot(state: ChatState, raw: unknown) {
  if (!state.sessionId || !raw || typeof raw !== 'object') return
  const permission = 'permission' in raw && typeof raw.permission === 'string' && raw.permission.trim()
    ? raw.permission.trim() : undefined
  const agentPreset = 'agentPreset' in raw && typeof raw.agentPreset === 'string' && raw.agentPreset.trim()
    ? raw.agentPreset.trim() : undefined
  const plan = 'plan' in raw && typeof raw.plan === 'boolean' ? raw.plan : undefined
  if (!permission && !agentPreset && plan === undefined) return
  return {
    scope: workspaceScope(state),
    permission,
    plan,
    agentPreset,
  }
}

// Keep the menu, keyboard controls and composer on the same confirmed selection.
// Provider-specific permission ids stay in the snapshot for the native menu.
export function confirmedRuntimeMode(state: ChatState, raw: unknown): Partial<ChatState> {
  const snapshot = runtimeModeSnapshot(state, raw)
  if (!snapshot) return {}
  const patch: Partial<ChatState> = {
    runtimeModeSnapshot: snapshot,
    runtimeModeRevision: (state.runtimeModeRevision ?? 0) + 1,
  }
  if (snapshot.plan !== undefined) patch.planMode = snapshot.plan
  if (snapshot.permission === 'auto' || snapshot.permission === 'always-approve') {
    patch.permissionMode = snapshot.permission
  } else if (snapshot.permission === 'normal') {
    patch.permissionMode = undefined
  }
  return patch
}
