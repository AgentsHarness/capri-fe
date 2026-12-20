import { paneOf } from '../paneScope'
import { setAgentDefaults } from '../agentDefaults'
import type { AgentPresetOption, ModeOption, ModePatch } from '../../api/types/session.payloads.generated'
import { commandAccess } from './commandAccess'
import { currentRuntime, viewRuntime } from './runtimes'
import { rosterSessionBusy, turnIsLive } from './turnStatus'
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
export function restoreRuntimeMode(get: () => ChatState, set: SetState, raw: unknown) {
  const { transport } = paneOf(get)
  const state = get()
  if (!state.sessionId) return
  const snapshot = runtimeModeSnapshot(state, raw)
  if (snapshot) {
    set({ runtimeModeSnapshot: snapshot })
    return
  }
  if (viewRuntime(state) !== 'codex' || !modeAccess(state).enabled) return
  const scope = workspaceScope(state)
  void transport.sessionState(state.sessionId).then(row => {
    const now = get()
    if (workspaceScope(now) !== scope || now.runtimeModeRevision !== state.runtimeModeRevision) return
    if (row.runtimeId === 'codex' && row.runtimeMode) set({ runtimeModeSnapshot: runtimeModeSnapshot(now, row.runtimeMode) })
  }, () => { /* The menu can still query the runtime on demand. */ })
}

export function modeAccess(state: ChatState, options?: ModeOption[], patch?: ModePatch) {
  const access = commandAccess(state)
  const enabled = currentRuntime(state)?.capabilities.sessionModes === true && access.ready
  const read = enabled && !state.newSessionPending && !state.historyLoading
  const live = turnIsLive(state) || rosterSessionBusy(state, state.sessionId)
  const livePermission = !!state.sessionId && patch?.plan === undefined &&
    options?.some(option => option.duringTurn && (!patch || option.value === patch.permission)) === true
  const write = read && (!live || livePermission) && !state.modeWriting && !state.modelWriting &&
    !state.compaction && !state.emptyWorktreeBusy && !state.historyLoadingMore
  const reason = write ? undefined
    : state.modeWriting ? '正在更新权限…'
    : state.modelWriting ? '正在切换模型…'
    : state.newSessionPending ? '正在创建会话…'
    : state.historyLoading || state.historyLoadingMore ? '历史加载完成后可切换权限'
    : state.compaction ? '上下文压缩完成后可切换权限'
    : '当前回合结束后可切换权限'
  return { enabled, read, write, reason, live }
}

export function readRuntimeModes(state: ChatState) {
  const { transport } = paneOf(state)
  return transport.runtimeModes(viewRuntime(state), state.sessionId)
}

export function draftMode(state: ChatState) {
  if (!state.sessionId && state.pendingMode?.scope === workspaceScope(state)) return state.pendingMode
}

export function canChooseAgentPreset(state: ChatState) {
  const runtime = currentRuntime(state)
  return !state.sessionId && !state.guestIdentity && runtime?.capabilities.agentPresets === true &&
    runtime.capabilities.sessionModes === true
}

export function selectAgentPreset(state: ChatState, scope: string, agentPreset: AgentPresetOption): Partial<ChatState> {
  if (workspaceScope(state) !== scope || !canChooseAgentPreset(state) || !modeAccess(state).write) return {}
  let patch = draftMode(state)?.patch
  if (!agentPreset.supportsPlan && patch?.plan !== undefined) {
    patch = patch.permission ? { permission: patch.permission } : undefined
  }
  return { pendingMode: { scope, patch, agentPreset } }
}

// A draft selection belongs to one empty workspace. A live selection only
// becomes visible after the owning session has confirmed it.
export async function changeRuntimeMode(get: () => ChatState, set: SetState, scope: string, patch: ModePatch, options?: ModeOption[]) {
  const { transport } = paneOf(get)
  const state = get()
  if (workspaceScope(state) !== scope || !modeAccess(state, options, patch).write) return
  if (!state.sessionId) {
    const prior = draftMode(state)
    if (patch.plan !== undefined && prior?.agentPreset?.supportsPlan === false) return
    set({ pendingMode: { ...prior, scope, patch: { ...prior?.patch, ...patch } } })
    return
  }
  set({ modeWriting: scope })
  try {
    const result = await transport.setRuntimeMode(viewRuntime(state), state.sessionId, patch)
    if (workspaceScope(get()) !== scope || !modeAccess(get()).read) return
    if (patch.permission && result?.permission === patch.permission) {
      setAgentDefaults(state.hostId, viewRuntime(state), { permission: result.permission })
    }
    return result
  } finally {
    if (get().modeWriting === scope) set({ modeWriting: undefined })
  }
}
