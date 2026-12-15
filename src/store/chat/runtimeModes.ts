import { transport } from '../../api/client'
import type { ModePatch } from '../../api/types/session.payloads.generated'
import { commandAccess } from './commandAccess'
import { modelBusy } from './modelCatalog'
import { currentRuntime, viewRuntime } from './runtimes'
import type { ChatState, SetState } from './types'
import { workspaceScope } from './workspace'

export function modeAccess(state: ChatState) {
  const access = commandAccess(state)
  const enabled = currentRuntime(state)?.capabilities.sessionModes === true && access.ready
  const read = enabled && !state.newSessionPending && !state.historyLoading
  const write = read && !modelBusy(state) && !state.modelWriting && (!state.sessionId || access.idle)
  return { enabled, read, write }
}

export function readRuntimeModes(state: ChatState) {
  return transport.runtimeModes(viewRuntime(state), state.sessionId)
}

// A draft selection belongs to one empty workspace. A live selection only
// becomes visible after the owning session has confirmed it.
export async function changeRuntimeMode(get: () => ChatState, set: SetState, scope: string, patch: ModePatch) {
  const state = get()
  if (workspaceScope(state) !== scope || !modeAccess(state).write) return
  if (!state.sessionId) {
    const prior = state.pendingMode?.scope === scope ? state.pendingMode.patch : undefined
    set({ pendingMode: { scope, patch: { ...prior, ...patch } } })
    return
  }
  set({ modeWriting: scope })
  try {
    const result = await transport.setRuntimeMode(viewRuntime(state), state.sessionId, patch)
    if (workspaceScope(get()) === scope && modeAccess(get()).read) return result
  } finally {
    if (get().modeWriting === scope) set({ modeWriting: undefined })
  }
}
