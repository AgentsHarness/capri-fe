import type { WorkspaceCapabilities } from '../../api/types/events'
import type { ScrollEntry } from '../../api/types/scroll'
import type { AgentPresetOption, ModePatch } from '../../api/types/session.payloads.generated'
import type { RuntimeInfo } from '../../api/rpc/runtimes'
import { EXTENSION_REQUIRES, type Capability, type ExtensionKey } from '../../api/types/session.generated'
import { loadStr, saveStr } from '../../lib/storage'
import type { ChatState, SetState } from './types'
import type { RuntimeStatus } from '../../api/hostSettings'

export type RuntimeSelection = {
  /** reattach 缺省时待核对，true 等待恢复，false 已确认归属、只需补齐历史和队列。 */
  recovery?: { runtimeId?: string; reattach?: boolean }
  runtimeHost?: string
  workspace?: WorkspaceCapabilities
  workspaceEpoch?: number
  workspaceGitRevision?: number
  runtimes?: RuntimeInfo[]
  runtimeChoice?: string
  sessionInUseScope?: string
  modelCatalogScope?: string
  modelDeferred?: boolean
  currentModelId?: string
  modelImages?: boolean
  draftDirectories?: string[]
  pendingMode?: { scope: string; patch?: ModePatch; agentPreset?: AgentPresetOption }
  runtimeModeSnapshot?: { scope: string; permission?: string; plan?: boolean; agentPreset?: string }
  modeWriting?: string
  runtimeModeRevision?: number
  modelWriting?: string
  runtimeModelRevision?: number
  modelLoadedRevision?: number
  branchDraft?: { scope: string } & Pick<Extract<ScrollEntry, { kind: 'user' }>, 'text' | 'images' | 'filePaths' | 'isShell'>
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

export function applyRuntimeCatalog(set: SetState, get: () => ChatState, status: RuntimeStatus) {
  const state = get()
  const hostId = state.hostId
  const previous = hostRuntimes(state)
  if (!hostId || status.hostId !== hostId || !previous || state.guestIdentity || state.hostUpgradeRequired) return
  const catalog = runtimeCatalog(hostId, status.runtimes, status.defaultRuntimeId)
  const available = new Set(catalog.runtimes?.map(agent => agent.id))
  const removed = previous.filter(row => !available.has(row.id))
  if (removed.length && !status.installed) return
  if (state.runtimeChoice && available.has(state.runtimeChoice)) catalog.runtimeChoice = state.runtimeChoice
  const reset = removed.some(row => row.id === viewRuntime(state))
  if (reset && state.sessionId) state.resetToEmpty(state.cwd)
  const recovered = !previous.length && available.size > 0 && status.ready && state.conn === 'error'
  set({ ...catalog, ...(reset ? resetRuntimeDraft(get()) : {}), ...(recovered ? { conn: 'ready', phaseText: '就绪' } : {}) })
  if (recovered) state.setLayerError('host', undefined)
  if (removed.length || available.size !== previous.length) void state.refreshSessions()
}

export function chooseRuntime(state: RuntimeView, id: string): Partial<ChatState> {
  if (!currentRuntime({ ...state, sessionId: undefined, runtimeChoice: id })) return {}
  if (state.hostId) saveStr(`capri.runtime.${state.hostId}`, id)
  return { ...resetRuntimeDraft(state), runtimeChoice: id, ...(!state.sessionId ? { entries: [] } : {}) }
}

function resetRuntimeDraft(state: RuntimeState): Partial<ChatState> {
  return {
    draftActive: true, draftDirectories: undefined, workspaceEpoch: (state.workspaceEpoch ?? 0) + 1,
    pendingMode: undefined, modeWriting: undefined,
    pendingModel: undefined, models: [], modelName: undefined, currentModelId: undefined, reasoningEffort: undefined,
    modelImages: undefined, modelCatalogScope: undefined, modelDeferred: undefined, modelWriting: undefined, emptyWorktreeBusy: false,
    ...(state.workspace?.worktree ? {} : { emptyWorktree: false, emptyWorktreeLabel: undefined }),
  }
}

export function newRuntime(state: RuntimeView): string | undefined {
  return currentRuntime({ ...state, sessionId: undefined })?.id
}

export function viewRuntime(state: RuntimeView): string {
  if (state.sessionId) return runtimeOf(state.sessionId, state) || state.recovery?.runtimeId || ''
  return state.runtimeChoice ?? soleRuntime(state.runtimes)
}

export function hostRuntimes(state: RuntimeView): RuntimeInfo[] | undefined {
  if (state.recovery?.reattach || !state.hostId || state.hostId !== state.runtimeHost || (state.selectedHostId && state.selectedHostId !== state.hostId)) return
  return state.runtimes
}

export function hostDisconnected(state: ChatState) {
  return !!state.recovery?.reattach || (state.conn !== 'ready' && state.conn !== 'busy') || !state.hostId ||
    state.runtimeHost !== state.hostId || (!!state.selectedHostId && state.selectedHostId !== state.hostId)
}

// 首次连接由 switchHost 握手。重连时启动中的快照也有 runtimeHost，漏掉 ready 后仍需再查。
export function needsHostHandshake(state: ChatState) {
  if (!state.runtimeHost && state.conn !== 'connecting') return true
  return !!state.recovery && state.conn !== 'ready' && state.conn !== 'busy'
}

export function currentRuntime(state: RuntimeView): RuntimeInfo | undefined {
  const runtimes = hostRuntimes(state)
  if (!runtimes) return
  const id = viewRuntime(state)
  return runtimes.find(item => item.available && item.id === id)
}

// nativeDelete covers archived rows only; nativeDirectDelete permits deleting visible sessions.
export function canDeleteSessionDirectly(state: ChatState, sessionId = state.sessionId) {
  if (state.guestIdentity || !sessionId) return false
  const id = runtimeOf(sessionId, state)
  const runtime = hostRuntimes(state)?.find(item => item.id === id && item.available)
  return !!runtime && runtime.capabilities.nativeDirectDelete === true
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
  if (!info || (!key.startsWith('host.') && !key.startsWith('catalog.') && !key.startsWith(`${info.id}.`))) return false
  const base = requires[key]
  return info.capabilities[key] === true && (!base || info.capabilities[base] === true)
}

export function sessionCapability(state: RuntimeView, capability: 'sessionStats' | 'sessionInfo' | 'sessionPlan' | 'contextUsage' | 'sessionUsage' | 'steer' | 'followUp'
  | 'compact' | 'queueClear' | 'queueEdit' | 'shell' | 'permissions'): boolean {
  return currentRuntime(state)?.capabilities[capability] === true
}

export function canReadSessionPlan(state: ChatState): boolean {
  if (state.conn !== 'ready' && state.conn !== 'busy') return false
  if (!state.sessionId || state.historyLoading || state.newSessionPending) return false
  if (state.sessionInUseScope && state.sessionInUseScope === runtimeScope(state.hostId, viewRuntime(state), state.sessionId)) {
    return false
  }
  return sessionCapability(state, 'sessionPlan')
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

export function runtimeReadError(error: unknown, subject: string) {
  if (!(error instanceof Error) && !(error instanceof DOMException)) return `读取${subject}失败`
  if (error.name === 'AbortError') return
  if (error.name === 'TimeoutError' || error.message === 'context deadline exceeded') {
    return `读取${subject}超时，请重试`
  }
  if (error instanceof TypeError) return '连接失败，请检查网络后重试'
  return error.message || `读取${subject}失败`
}
