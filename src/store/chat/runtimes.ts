import type { WorkspaceCapabilities } from '../../api/types/events'
import type { ModePatch } from '../../api/types/session.payloads.generated'
import type { RuntimeInfo } from '../../api/rpc/runtimes'
import { EXTENSION_REQUIRES, type Capability, type ExtensionKey } from '../../api/types/session.generated'
import { KEY } from '../../lib/keys'
import { loadJSON, loadStr, removeKey, saveJSON, saveStr } from '../../lib/storage'
import type { ChatState } from './types'

export type RuntimeSelection = {
  runtimeHost?: string
  workspace?: WorkspaceCapabilities
  workspaceEpoch?: number
  workspaceGitRevision?: number
  runtimes?: RuntimeInfo[]
  runtimeChoice?: string
  sessionInUseScope?: string
  modelCatalogScope?: string
  currentModelId?: string
  modelImages?: boolean
  pendingMode?: { scope: string; patch: ModePatch }
  modeWriting?: string
  runtimeModeRevision?: number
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
  const declared = state?.sessions?.find((s) => s.sessionId === sessionId)?.runtimeId?.trim()
  if (declared) return declared
  for (const group of state?.workspaces ?? []) {
    const runtimeId = group.sessions.find((s) => s.sessionId === sessionId)?.runtimeId?.trim()
    if (runtimeId) return runtimeId
  }
  return soleRuntime(state?.runtimes)
}

// Session IDs are opaque. Without an owner only a single-runtime catalog is unambiguous.
export function soleRuntime(runtimes?: RuntimeInfo[]): string {
  return runtimes?.length === 1 ? runtimes[0].id : ''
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
  if (!currentRuntime({ ...state, sessionId: undefined, runtimeChoice: id })) return {}
  if (state.hostId) saveStr(`capri.runtime.${state.hostId}`, id)
  return {
    runtimeChoice: id, workspaceEpoch: (state.workspaceEpoch ?? 0) + 1,
    pendingMode: undefined, modeWriting: undefined,
    pendingModel: undefined, models: [], modelName: undefined, currentModelId: undefined, reasoningEffort: undefined,
    modelImages: undefined, modelCatalogScope: undefined, modelWriting: undefined, emptyWorktreeBusy: false,
    ...(state.workspace?.worktree ? {} : { emptyWorktree: false, emptyWorktreeLabel: undefined }),
  }
}

export function newRuntime(state: RuntimeView): string | undefined {
  return currentRuntime({ ...state, sessionId: undefined })?.id
}

export function viewRuntime(state: RuntimeView): string {
  if (state.sessionId) return runtimeOf(state.sessionId, state)
  return state.runtimeChoice ?? soleRuntime(state.runtimes)
}

export function hostRuntimes(state: RuntimeView): RuntimeInfo[] | undefined {
  if (!state.hostId || state.hostId !== state.runtimeHost || (state.selectedHostId && state.selectedHostId !== state.hostId)) return
  return state.runtimes
}

export function currentRuntime(state: RuntimeView): RuntimeInfo | undefined {
  const runtimes = hostRuntimes(state)
  if (!runtimes) return
  const id = viewRuntime(state)
  return runtimes.find(item => item.available && item.id === id)
}

export function queueCapabilities(state: RuntimeView) {
  const runtime = currentRuntime(state)
  const status = !state.hostId || !state.runtimeHost ? 'pending'
    : state.hostId !== state.runtimeHost || (state.selectedHostId && state.selectedHostId !== state.hostId) ? 'stale'
    : runtime ? 'ready' : 'unavailable'
  const allowed = (key: Capability) => runtime?.capabilities[key] === true
  const edit = allowed('queueEdit')
  const followUp = allowed('followUp')
  const steer = allowed('steer')
  const nativePreference = allowed('nativeFollowUpPreference')
  return {
    status, followUp, steer, nativePreference, edit,
    hosted: allowed('hostQueue'), interject: allowed('interject'),
    toggle: followUp && (steer || nativePreference),
    clear: allowed('queueClear'), remove: allowed('queueRemove'), reorder: allowed('queueReorder'),
    promote: allowed('queueInterject'), lock: edit && allowed('queueEditLock'),
  }
}

const requires: Partial<Record<ExtensionKey, Capability>> = EXTENSION_REQUIRES

export function extensionGranted(info: RuntimeInfo | undefined, key: ExtensionKey): boolean {
  if (!info || (!key.startsWith('host.') && !key.startsWith(`${info.id}.`))) return false
  const base = requires[key]
  return info.capabilities[key] === true && (!base || info.capabilities[base] === true)
}

export function sessionCapability(state: RuntimeView, capability: 'sessionStats' | 'sessionInfo' | 'contextUsage' | 'sessionUsage' | 'steer' | 'followUp'
  | 'compact' | 'queueClear' | 'queueEdit' | 'shell' | 'permissions'): boolean {
  return currentRuntime(state)?.capabilities[capability] === true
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

const followUpListeners = new Set<() => void>()

export function onRuntimeFollowUpChange(listener: () => void) {
  followUpListeners.add(listener)
  return () => { followUpListeners.delete(listener) }
}

export function setRuntimeFollowUp(state: RuntimeView, next: 'steer' | 'queue') {
  saveStr(KEY.runtimeFollowUp + runtimeScope(state.hostId, viewRuntime(state)), next)
  followUpListeners.forEach(listener => listener())
}
