import type { RuntimeInfo } from '../../api/rpc/runtimes'
import { KEY } from '../../lib/keys'
import { loadJSON, loadStr, removeKey, saveJSON, saveStr } from '../../lib/storage'
import type { ChatState } from './types'

export type RuntimeSelection = {
  runtimeHost?: string
  guestActivity?: boolean
  workspace?: import('../../api/types/events').WorkspaceCapabilities
  workspaceEpoch?: number
  workspaceGitRevision?: number
  runtimes?: RuntimeInfo[]
  runtimeChoice?: string
  modelCatalogScope?: string
  currentModelId?: string
  modelImages?: boolean
  modelWriting?: string
  runtimeModelRevision?: number
  modelLoadedRevision?: number
  branchDraft?: { scope: string; text: string }
  historyWriteScope?: string
  pendingBranch?: { scope: string; sessionId: string; cwd: string; reopen?: () => Promise<void> }
  compaction?: { sessionId: string }
}

type RuntimeState = RuntimeSelection & { hostId?: string }

type RuntimeView = RuntimeState & Partial<Pick<ChatState, 'sessions' | 'sessionId' | 'workspaces' | 'selectedHostId'>>

export function runtimeOf(sessionId?: string, state?: RuntimeView): string {
  const declared = state?.sessions?.find((s) => s.sessionId === sessionId)?.runtimeId
  if (declared) return declared
  for (const group of state?.workspaces ?? []) {
    const runtimeId = group.sessions.find((s) => s.sessionId === sessionId)?.runtimeId
    if (runtimeId) return runtimeId
  }
  const prefix = sessionId?.match(/^(.+)_[0-9a-f]{32}$/)?.[1]
  if (prefix && state?.runtimes?.some((runtime) => runtime.id === prefix)) return prefix
  return sessionId?.match(/^(pi|dsh|codex)_[0-9a-f]{32}$/)?.[1] ?? 'grok'
}

export function runtimeCatalog(hostId?: string, runtimes?: RuntimeInfo[], preferred?: string): Partial<RuntimeState> {
  const available = runtimes?.filter((item) => item.available)
  const saved = hostId ? loadStr(`capri.runtime.${hostId}`) : null
  const choice = available?.find((item) => item.id === saved)
    ?? available?.find((item) => item.id === preferred)
    ?? available?.[0]
  return { runtimeHost: hostId, runtimes: available, runtimeChoice: choice?.id }
}

export function chooseRuntime(state: RuntimeState, id: string): Partial<ChatState> {
  if (state.hostId !== state.runtimeHost || !state.runtimes?.some((item) => item.id === id)) return {}
  if (state.hostId) saveStr(`capri.runtime.${state.hostId}`, id)
  return {
    runtimeChoice: id, workspaceEpoch: (state.workspaceEpoch ?? 0) + 1,
    pendingModel: undefined, models: [], modelName: undefined, currentModelId: undefined, reasoningEffort: undefined,
    modelImages: undefined, modelCatalogScope: undefined, modelWriting: undefined, emptyWorktreeBusy: false,
    ...(state.workspace?.worktree ? {} : { emptyWorktree: false, emptyWorktreeLabel: undefined }),
  }
}

export function newRuntime(state: RuntimeState): string | undefined {
  if (state.hostId !== state.runtimeHost) return undefined
  return state.runtimeChoice
}

export function viewRuntime(state: RuntimeView): string {
  if (!state.sessionId) return newRuntime(state) ?? 'grok'
  return runtimeOf(state.sessionId, state)
}

// Before capabilityVersion 1 only Grok omitted compact and used the old
// URI. Require a matching catalog or a completed pre-catalog handshake.
export function legacyCompact(state: RuntimeView): boolean {
  if (!state.runtimeHost || state.runtimeHost !== state.hostId || viewRuntime(state) !== 'grok') return false
  const runtime = state.runtimes?.find((item) => item.id === 'grok')
  if (!runtime) return state.runtimes == null
  return runtime.available && runtime.capabilityVersion == null && runtime.capabilities.compact == null
}

// Compact, models, commands, metrics and history were negotiated separately.
// Only v6 makes every queue operation opt-in. Older Pi catalogs described
// editing as a group. ACP's native text interjection is distinct from steer.
export function queueCapabilities(state: RuntimeView) {
  const id = viewRuntime(state)
  const runtime = state.runtimes?.find(item => item.id === id)
  const status = !state.hostId || !state.runtimeHost ? 'pending'
    : state.hostId !== state.runtimeHost || (state.selectedHostId && state.selectedHostId !== state.hostId) ? 'stale'
    : state.runtimes && !runtime?.available ? 'unavailable' : 'ready'
  const ready = status === 'ready'
  const standard = (runtime?.capabilityVersion ?? 0) >= 6
  const oldNative = !standard && id === 'grok'
  const oldHost = !standard && id === 'pi'
  const caps = runtime?.capabilities ?? {}
  const allowed = (key: string, fallback = false) => ready && (caps[key] ?? (!standard && fallback))
  const edit = allowed('queueEdit', oldNative)
  const followUp = allowed('followUp', oldNative || oldHost)
  const steer = allowed('steer', oldHost && caps.followUp !== false)
  const nativePreference = allowed('nativeFollowUpPreference', oldNative)
  return {
    status, standard, followUp, steer, nativePreference, edit,
    hosted: allowed('hostQueue', oldHost || (!oldNative && edit)),
    interject: allowed('interject', oldNative && caps.grokExtensions !== false),
    toggle: followUp && (steer || nativePreference),
    clear: allowed('queueClear', oldNative),
    remove: allowed('queueRemove', edit), reorder: allowed('queueReorder', edit),
    promote: allowed('queueInterject', edit), lock: edit && allowed('queueEditLock', oldNative),
  }
}

export function sessionCapability(state: RuntimeView, capability: 'sessionStats' | 'billing' | 'sessionInfo' | 'contextUsage' | 'sessionUsage' | 'steer' | 'followUp'
  | 'compact' | 'queueClear' | 'queueEdit'
  | 'fileSearch' | 'gitDiff' | 'shell' | 'permissions'): boolean {
  const id = viewRuntime(state)
  const runtime = state.runtimes?.find((item) => item.id === id)
  const advertised = runtime?.capabilities[capability]
  if (['sessionStats', 'sessionInfo', 'contextUsage', 'sessionUsage', 'billing'].includes(capability)) {
    if (!state.hostId || state.runtimeHost !== state.hostId || (state.selectedHostId && state.selectedHostId !== state.hostId)) return false
    if (state.runtimes && !runtime?.available) return false
    if (capability === 'billing') {
      const caps = runtime?.capabilities
      if (caps?.grokExtensions === false || caps?.billing !== true || caps?.['grok.billing'] === false) return false
      return caps?.['grok.billing'] ?? ((runtime?.capabilityVersion ?? 0) < 9 && advertised === true)
    }
    if (advertised != null) return advertised === true
    if ((runtime?.capabilityVersion ?? 0) >= 4) return false
    return capability === 'sessionStats' || capability === 'sessionInfo' || id === 'grok'
  }
  if (capability === 'shell' || capability === 'permissions' || capability === 'compact') {
    if (!state.hostId || state.runtimeHost !== state.hostId || (state.selectedHostId && state.selectedHostId !== state.hostId) ||
      (state.runtimes && !runtime?.available)) return false
    if (capability !== 'compact') return advertised ?? ((runtime?.capabilityVersion ?? 0) < 9 && id === 'grok')
    return advertised == null ? legacyCompact(state) : !!runtime?.available && advertised === true
  }
  if (capability === 'steer' || capability === 'followUp') return queueCapabilities(state)[capability]
  if (capability === 'queueEdit') return queueCapabilities(state).edit
  if (capability === 'queueClear') return queueCapabilities(state).clear
  if (advertised != null) return advertised
  return id === 'grok'
}

export function sessionCommand(state: RuntimeView, text: string) {
  if (!state.sessionId) return
  switch (text.trimEnd()) {
    case '/context': return sessionCapability(state, 'contextUsage') ? 'context' : undefined
    case '/usage': return sessionCapability(state, 'sessionUsage') ? 'session-usage' : undefined
    case '/session-info': return sessionCapability(state, 'sessionInfo') ? 'session-info' : undefined
  }
}

export function runtimeScope(hostId: string | undefined, runtimeId: string, sessionId?: string) {
  return JSON.stringify([hostId, runtimeId, sessionId])
}

export function activeRuntimeScope(state: RuntimeView) {
  return runtimeScope(state.hostId, viewRuntime(state), state.sessionId)
}

type ModelChoice = { modelId: string; reasoningEffort?: string; contextWindow?: number }

export function runtimeDefault(hostId: string | undefined, id: string): ModelChoice | undefined {
  if (!hostId) return
  const value = loadJSON<ModelChoice | null>(KEY.runtimeModel + runtimeScope(hostId, id), null)
  if (typeof value?.modelId !== 'string' || !value.modelId) return
  return {
    modelId: value.modelId,
    contextWindow: typeof value.contextWindow === 'number' ? value.contextWindow : undefined,
    reasoningEffort: typeof value.reasoningEffort === 'string' ? value.reasoningEffort : undefined,
  }
}

export function setRuntimeDefault(hostId: string, id: string, choice?: ModelChoice) {
  const key = KEY.runtimeModel + runtimeScope(hostId, id)
  if (choice) saveJSON(key, choice)
  else removeKey(key)
}

export function runtimeFollowUp(state: RuntimeView, fallback?: string): 'steer' | 'queue' {
  if (queueCapabilities(state).nativePreference) return fallback === 'steer' ? 'steer' : 'queue'
  const value = loadStr(KEY.runtimeFollowUp + runtimeScope(state.hostId, viewRuntime(state)))
  return (value ?? fallback) === 'steer' ? 'steer' : 'queue'
}

export function setRuntimeFollowUp(state: RuntimeView, next: 'steer' | 'queue') {
  saveStr(KEY.runtimeFollowUp + runtimeScope(state.hostId, viewRuntime(state)), next)
}
