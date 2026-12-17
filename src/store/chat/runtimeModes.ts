import { transport } from '../../api/client'
import type { ModePatch } from '../../api/types/session.payloads.generated'
import { commandAccess } from './commandAccess'
import { modelBusy } from './modelCatalog'
import { currentRuntime, viewRuntime } from './runtimes'
import type { ChatState, SetState } from './types'
import { workspaceScope } from './workspace'

// Resume and live notifications can carry just the selected preset. The menu
// still needs the runtime's current choices before allowing any writes.
export function runtimeModeSnapshot(state: ChatState, raw: unknown) {
  if (!state.sessionId || !raw || typeof raw !== 'object' || !('permission' in raw)) return
  if (typeof raw.permission !== 'string' || !raw.permission.trim()) return
  return {
    scope: workspaceScope(state), permission: raw.permission,
    plan: 'plan' in raw && typeof raw.plan === 'boolean' ? raw.plan : undefined,
  }
}

// A reconnect only lists resident sessions. For an evicted Codex session the
// read-only state endpoint can still resolve the saved preset without a writer.
export function restoreModeOnHello(get: () => ChatState, set: SetState, raw: unknown) {
  const state = get()
  if (!state.sessionId || !modeAccess(state).enabled) return
  const snapshot = runtimeModeSnapshot(state, raw)
  if (snapshot) {
    set({ runtimeModeSnapshot: snapshot })
    return
  }
  if (viewRuntime(state) !== 'codex') return
  const scope = workspaceScope(state)
  void transport.sessionState(state.sessionId).then(row => {
    const now = get()
    if (workspaceScope(now) !== scope || now.runtimeModeRevision !== state.runtimeModeRevision) return
    if (row.runtimeId === 'codex' && row.runtimeMode) set({ runtimeModeSnapshot: runtimeModeSnapshot(now, row.runtimeMode) })
  }, () => { /* The menu can still query the runtime on demand. */ })
}

export function modeAccess(state: ChatState) {
  const access = commandAccess(state)
  const enabled = currentRuntime(state)?.capabilities.sessionModes === true && access.ready
  const read = enabled && !state.newSessionPending && !state.historyLoading
  const write = read && !modelBusy(state) && !state.modelWriting && (!state.sessionId || access.idle)
  const reason = write ? undefined
    : state.modeWriting ? '正在更新权限…'
    : state.modelWriting ? '正在切换模型…'
    : state.newSessionPending ? '正在创建会话…'
    : state.historyLoading || state.historyLoadingMore ? '历史加载完成后可切换权限'
    : state.compaction ? '上下文压缩完成后可切换权限'
    : '当前回合结束后可切换权限'
  return { enabled, read, write, reason }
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
