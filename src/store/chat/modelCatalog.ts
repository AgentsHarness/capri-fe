import { transport } from '../../api/client'
import { CAPABILITY_SINCE } from '../../api/types/session.generated'
import type { RuntimeModels } from '../../api/rpc/runtimes'
import type { ModelOption } from '../../api/types'
import { pushToast } from '../toast'
import { activeContextWindow, contextWindowOptions, modelTitle, normalizeEffortOption } from './model'
import { runtimeDefault, setRuntimeDefault, viewRuntime } from './runtimes'
import { turnIsLive } from './turnStatus'
import type { ChatState, SetState } from './types'
import { extension } from './extensions'
import { workspaceScope } from './workspace'

// v1 made only Compact authoritative. Older Grok clients read the ACP
// snapshot and apply a pending selection after creation.
export function modelAccess(s: ChatState) {
  const id = viewRuntime(s)
  const info = s.runtimes?.find((r) => r.id === id)
  const caps = info?.capabilities
  const ready = !!s.hostId && s.runtimeHost === s.hostId && (!s.selectedHostId || s.selectedHostId === s.hostId)
  const modern = (info?.capabilityVersion ?? 0) >= CAPABILITY_SINCE.modelCatalog
  const snapshot = !modern && id === 'grok' && caps?.modelPreview !== true
  const allowed = ready && !s.guestIdentity && (info?.available ?? (snapshot && !s.runtimes))
  const change = allowed && (caps?.modelSwitch ?? snapshot)
  const preview = allowed && (caps?.modelPreview ?? snapshot)
  const read = s.sessionId ? allowed && (caps?.modelCatalog ?? (!modern && change)) : preview
  const write = read && change
  return {
    read, write, snapshot, preview,
    effort: write && (caps?.reasoningEffort ?? snapshot),
    preference: change && caps?.modelPreference === true,
    config: allowed && extension(s, 'grok.models'),
    manage: allowed && extension(s, 'grok.models', true),
  }
}

export function modelBusy(s: ChatState) {
  return !!(turnIsLive(s) || s.compaction || s.newSessionPending || s.historyLoading || s.emptyWorktreeBusy ||
    s.conn === 'offline' || s.conn === 'connecting' || s.conn === 'error' ||
    s.sessions?.some((row) => row.sessionId === s.sessionId && row.status?.busy))
}

export function modelRows(s: ChatState): ModelOption[] {
  const access = modelAccess(s)
  if (!access.read || (!access.snapshot && s.modelCatalogScope !== workspaceScope(s))) return []
  return s.models.filter((row) => row.available !== false).map((row) => {
    if (access.effort && row.supportsReasoningEffort !== false) return row
    return { ...row, reasoningEfforts: undefined }
  })
}

export function findModel(rows: ModelOption[], query: string) {
  if (!query) return
  const exact = rows.find((m) => m.modelId === query)
  if (exact) return exact
  const key = query.toLowerCase()
  const ids = rows.filter((m) => m.modelId.toLowerCase() === key)
  const matches = ids.length ? ids : rows.filter((m) => m.name?.toLowerCase() === key)
  return matches.length === 1 ? matches[0] : undefined
}

export function activeModel(s: ChatState) {
  const rows = modelRows(s)
  return s.currentModelId ? rows.find((row) => row.modelId === s.currentModelId) : findModel(rows, s.modelName || '')
}

export function canUseImages(s: ChatState) {
  if (s.guestIdentity || !s.hostId || s.runtimeHost !== s.hostId || (s.selectedHostId && s.selectedHostId !== s.hostId) ||
      (s.conn !== 'ready' && s.conn !== 'busy')) return false
  const info = s.runtimes?.find((r) => r.id === viewRuntime(s))
  const negotiated = s.modelCatalogScope === workspaceScope(s) ? s.modelImages : undefined
  if (!info) return !s.runtimes && viewRuntime(s) === 'grok' && negotiated !== false
  if (!info.available || info.capabilities.images === false || negotiated === false) return false
  if (info.capabilities.imageHandshake && (!s.sessionId || negotiated !== true)) return false
  const allowed = info.capabilities.images ?? ((info.capabilityVersion ?? 0) < CAPABILITY_SINCE.images && info.id === 'grok')
  return allowed && activeModel(s)?.supportsImages !== false
}

function options(data: RuntimeModels): ModelOption[] {
  return data.availableModels.filter((m) => typeof m?.modelId === 'string' && m.modelId).map((m) => {
    const levels = m.supportsReasoning === false || !Array.isArray(m.reasoningEfforts) ? [] : m.reasoningEfforts
    const reasoningEfforts = levels.map((level) => {
      const opt = normalizeEffortOption(m.effortOptions?.find((item) => item.value === level) ?? level)
      if (opt && m.defaultEffort === opt.value) opt.default = true
      return opt
    }).filter((opt) => opt != null)
    return { ...m, name: typeof m.name === 'string' && m.name || m.modelId, supportsReasoningEffort: m.supportsReasoning, reasoningEfforts }
  })
}

type Choice = NonNullable<ChatState['pendingModel']>
export function validChoice(rows: ModelOption[], choice: Choice) {
  const row = rows.find((m) => m.modelId === choice.modelId && m.available !== false)
  return !!row && (!choice.reasoningEffort || row.reasoningEfforts?.some((opt) => opt.value === choice.reasoningEffort)) &&
    (!choice.contextWindow || contextWindowOptions(row).includes(choice.contextWindow))
}

export function applyCatalog(s: ChatState, set: SetState, data: RuntimeModels) {
  const models = options(data)
  const access = modelAccess(s)
  const runtime = viewRuntime(s)
  const saved = !s.sessionId && access.preference ? runtimeDefault(s.hostId, runtime) : undefined
  const invalid = (choice: Choice) => !validChoice(models, choice) || (!!choice.reasoningEffort && !access.effort)
  const removed = saved && invalid(saved)
  if (removed && s.hostId) setRuntimeDefault(s.hostId, runtime)
  const pending = !s.sessionId && s.pendingModel && !invalid(s.pendingModel) ? s.pendingModel : undefined
  if (removed || (!s.sessionId && s.pendingModel && !pending)) pushToast('所选模型或档位已不可用，请重新选择')
  const choice = pending ?? (removed ? undefined : saved)
  const currentModelId = choice?.modelId ?? data.currentModelId
  const row = models.find((m) => m.modelId === currentModelId)
  if (row && choice?.contextWindow) row.contextWindowSelection = choice.contextWindow
  const size = activeContextWindow(row)
  const effort = choice ? choice.reasoningEffort : data.reasoningEffort
  set({ models, currentModelId, modelName: row ? modelTitle(models, row) : currentModelId,
    reasoningEffort: row?.supportsReasoningEffort === false ? undefined : effort || undefined,
    pendingModel: pending, modelLoadedRevision: s.runtimeModelRevision, modelCatalogScope: workspaceScope(s), modelImages: data.supportsImages,
    ...(s.sessionId && (size || s.currentModelId && s.currentModelId !== currentModelId)
      ? { usage: { used: s.usage?.used, size } } : {}),
  })
}

const reads = new Map<string, Promise<RuntimeModels | undefined>>()

export function readModels(get: () => ChatState, set: SetState) {
  const state = get()
  const access = modelAccess(state)
  if (!access.read || access.snapshot) return Promise.resolve(undefined)
  const key = workspaceScope(state)
  const revision = state.runtimeModelRevision
  const request = JSON.stringify([key, revision])
  const pending = reads.get(request)
  if (pending) return pending
  const current = () => workspaceScope(get()) === key && get().runtimeModelRevision === revision && modelAccess(get()).read
  const read = transport.runtimeModels(viewRuntime(state), state.sessionId).then((data) => {
    if (!current()) return
    applyCatalog(get(), set, data)
    return data
  }).catch((error: unknown) => {
    if (current()) throw error
    return undefined
  }).finally(() => reads.delete(request))
  reads.set(request, read)
  return read
}
