import { paneOf, paneService } from '../paneScope'
import { setAgentDefaults } from '../agentDefaults'
import type { AgentPresetOption, ModeOption, ModePatch, RuntimeModes } from '../../api/types/session.payloads.generated'
import { modesFor } from './modePersist'
import { isPlanPermissionSignal } from './modeView'
import { confirmedRuntimeMode } from './modeSnapshot'
import { commandAccess } from './commandAccess'
import { currentRuntime, viewRuntime } from './runtimes'
import { rosterSessionBusy, turnIsLive } from './turnStatus'
import type { ChatState, SetState } from './types'
import { workspaceScope } from './workspace'

// The approval response and the resolved event can arrive in either order.
export function approvedPlanExit(state: ChatState): Partial<ChatState> {
  const { markPlanExitApproved, savePlanMode } = modesFor(state)
  markPlanExitApproved(state)
  if (state.sessionId) savePlanMode(state.sessionId, false)
  const snapshot = state.runtimeModeSnapshot
  return {
    planMode: false,
    runtimeModeRevision: (state.runtimeModeRevision ?? 0) + 1,
    ...(snapshot?.scope === workspaceScope(state) ? { runtimeModeSnapshot: { ...snapshot, plan: false } } : {}),
    ...(isPlanPermissionSignal(state.permissionMode) ? { permissionMode: undefined } : {}),
  }
}

// Only passive reads and broadcasts can be late echoes of an approved exit.
export function observedRuntimeMode(state: ChatState, raw: unknown) {
  const patch = confirmedRuntimeMode(state, raw)
  if (patch.runtimeModeSnapshot?.plan && modesFor(state).planOnWithinGrace(state)) {
    patch.runtimeModeSnapshot.plan = false
    patch.planMode = false
  }
  return patch
}

// A reconnect only lists resident sessions. For an evicted Codex session the
// read-only state endpoint can still resolve the saved preset without a writer.
export function restoreRuntimeMode(get: () => ChatState, set: SetState, raw: unknown) {
  const { transport } = paneOf(get)
  const state = get()
  if (!state.sessionId) return
  const patch = observedRuntimeMode(state, raw)
  if (patch.runtimeModeSnapshot) {
    set(patch)
    return
  }
  if (currentRuntime(state)?.capabilities.sessionModes !== true || !commandAccess(state).ready) return
  const scope = workspaceScope(state)
  void transport.sessionState(state.sessionId).then(row => {
    const now = get()
    if (workspaceScope(now) !== scope || now.runtimeModeRevision !== state.runtimeModeRevision || now.modeWriting) return
    if (row.sessionId !== state.sessionId || (row.runtimeId && row.runtimeId !== viewRuntime(now))) return
    if (row.runtimeMode) set(observedRuntimeMode(now, row.runtimeMode))
  }, () => { /* The menu can still query the runtime on demand. */ })
}

export function modeAccess(
  state: ChatState,
  options?: ModeOption[],
  patch?: ModePatch,
  agentPresets?: AgentPresetOption[],
  planDuringTurn?: boolean,
) {
  const access = commandAccess(state)
  const enabled = currentRuntime(state)?.capabilities.sessionModes === true && access.ready
  const read = enabled && !state.newSessionPending && !state.historyLoading
  const live = turnIsLive(state) || rosterSessionBusy(state, state.sessionId)
  const livePermission = !!state.sessionId && patch?.plan === undefined && patch?.agentPreset === undefined &&
    options?.some(option => option.duringTurn && (!patch || option.value === patch.permission)) === true
  const livePlan = !!state.sessionId && patch?.plan !== undefined && patch?.agentPreset === undefined &&
    planDuringTurn === true &&
    (patch.permission === undefined || options?.some(option => option.duringTurn && option.value === patch.permission) === true)
  const liveAgentPreset = !!state.sessionId && patch?.plan === undefined && patch?.agentPreset !== undefined &&
    (patch.permission === undefined || options?.some(option => option.duringTurn && option.value === patch.permission) === true) &&
    agentPresets?.some(preset => preset.duringTurn && preset.id === patch.agentPreset) === true
  const write = read && (!live || livePermission || livePlan || liveAgentPreset) && !state.modeWriting && !state.modelWriting &&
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

export function agentModeAccess(state: ChatState, agentPresets?: AgentPresetOption[]) {
  const access = commandAccess(state)
  const enabled = currentRuntime(state)?.capabilities.sessionModes === true && access.ready
  const read = enabled && !state.newSessionPending && !state.historyLoading
  const live = turnIsLive(state) || rosterSessionBusy(state, state.sessionId)
  const duringTurn = !!state.sessionId && agentPresets?.some(preset => preset.duringTurn) === true
  const write = read && (!live || duringTurn) && !state.modeWriting && !state.modelWriting &&
    !state.compaction && !state.emptyWorktreeBusy && !state.historyLoadingMore
  const reason = write ? undefined
    : state.modeWriting ? '正在更新模式…'
    : state.modelWriting ? '正在切换模型…'
    : state.newSessionPending ? '正在创建会话…'
    : state.historyLoading || state.historyLoadingMore ? '历史加载完成后可切换模式'
    : state.compaction ? '上下文压缩完成后可切换模式'
    : '当前回合结束后可切换模式'
  return { enabled, read, write, reason, live, duringTurn }
}

const readsFor = paneService(() => new Map<string, Promise<RuntimeModes>>())

export function readRuntimeModes(state: ChatState) {
  const { transport } = paneOf(state)
  const reads = readsFor(state)
  const cwd = state.sessionId ? undefined : state.emptyCwd?.trim() || undefined
  const key = JSON.stringify([workspaceScope(state), state.runtimeModeRevision, modeAccess(state).live, cwd])
  const pending = reads.get(key)
  if (pending) return pending
  const read = (cwd
    ? transport.runtimeModes(viewRuntime(state), state.sessionId, cwd)
    : transport.runtimeModes(viewRuntime(state), state.sessionId)
  ).finally(() => {
    if (reads.get(key) === read) reads.delete(key)
  })
  reads.set(key, read)
  return read
}

export function draftMode(state: ChatState) {
  if (state.pendingMode?.scope === workspaceScope(state)) return state.pendingMode
}

export function canSwitchAgentPreset(state: ChatState) {
  const runtime = currentRuntime(state)
  return runtime?.capabilities.agentPresetSwitch === true && runtime.capabilities.sessionModes === true
}

export function canChooseAgentPreset(state: ChatState) {
  const runtime = currentRuntime(state)
  return !state.sessionId && !state.guestIdentity && runtime?.capabilities.agentPresets === true &&
    runtime.capabilities.agentPresetSwitch !== true && runtime.capabilities.sessionModes === true
}

export function canViewAgentPreset(state: ChatState) {
  const runtime = currentRuntime(state)
  return !!state.sessionId && runtime?.capabilities.agentPresets === true &&
    runtime.capabilities.agentPresetSwitch !== true && runtime.capabilities.sessionModes === true
}

export function hasAgentModeControl(state: ChatState) {
  return canSwitchAgentPreset(state) || canChooseAgentPreset(state) || canViewAgentPreset(state)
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
export async function changeRuntimeMode(
  get: () => ChatState,
  set: SetState,
  scope: string,
  patch: ModePatch,
  options?: ModeOption[],
  deferred = false,
  agentPresets?: AgentPresetOption[],
  planDuringTurn?: boolean,
) {
  const { transport } = paneOf(get)
  const state = get()
  if (workspaceScope(state) !== scope || !modeAccess(state, options, patch, agentPresets, planDuringTurn).write) return
  if (!state.sessionId || deferred || draftMode(state)) {
    const prior = draftMode(state)
    if (patch.plan !== undefined && prior?.agentPreset?.supportsPlan === false) return
    set({ pendingMode: { ...prior, scope, patch: { ...prior?.patch, ...patch } } })
    return
  }
  // A refresh after the write must not join a read started before it.
  readsFor(state).clear()
  set({ modeWriting: scope })
  try {
    const result = await transport.setRuntimeMode(viewRuntime(state), state.sessionId, patch)
    const now = get()
    if (workspaceScope(now) !== scope || !modeAccess(now).read) return
    if (result) set(confirmedRuntimeMode(now, result))
    if (patch.permission && result?.permission === patch.permission) {
      setAgentDefaults(state.hostId, viewRuntime(state), { permission: result.permission })
    }
    return result
  } finally {
    if (get().modeWriting === scope) set({ modeWriting: undefined })
  }
}
