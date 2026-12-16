import { transport } from '../../api/client'
import type { RuntimeModels } from '../../api/rpc/runtimes'
import type { ModelOption } from '../../api/types'
import { resolveEffort } from '../../lib/modelEffort'
import { pushToast } from '../toast'
import { activeContextWindow, contextWindowOptions, modelTitle, normalizeEffortOption } from './model'
import { currentRuntime, runtimeDefault, setRuntimeDefault, viewRuntime } from './runtimes'
import { turnIsLive } from './turnStatus'
import type { ChatState, SetState } from './types'
import { feature } from './extensions'
import { markSessionInUse, sessionInUse, workspaceScope } from './workspace'

export function modelAccess(s: ChatState) {
  const caps = s.guestIdentity ? undefined : currentRuntime(s)?.capabilities
  const change = caps?.modelSwitch === true
  const preview = caps?.modelPreview === true
  const read = s.sessionId ? caps?.modelCatalog === true && !sessionInUse(s) : preview
  const write = read && change
  return {
    read, write, preview,
    effort: write && caps?.reasoningEffort === true,
    preference: change && caps?.modelPreference === true,
    config: !!feature(s, 'models'),
    manage: !!feature(s, 'defaultModel'),
  }
}

export function modelBusy(s: ChatState) {
  return !!(s.modeWriting || turnIsLive(s) || s.compaction || s.newSessionPending || s.historyLoading || s.emptyWorktreeBusy ||
    s.conn === 'offline' || s.conn === 'connecting' || s.conn === 'error' ||
    s.sessions?.some((row) => row.sessionId === s.sessionId && row.status?.busy))
}

export function modelRows(s: ChatState): ModelOption[] {
  const access = modelAccess(s)
  if (!access.read || s.modelCatalogScope !== workspaceScope(s)) return []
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
  if (s.guestIdentity || (s.conn !== 'ready' && s.conn !== 'busy')) return false
  const caps = currentRuntime(s)?.capabilities
  if (caps?.images !== true) return false
  const negotiated = s.modelCatalogScope === workspaceScope(s) ? s.modelImages : undefined
  if (caps.imageHandshake && (negotiated !== true || (!s.sessionId && !caps.modelPreview))) return false
  return negotiated !== false && activeModel(s)?.supportsImages !== false
}

export function catalogOptions(data: RuntimeModels): ModelOption[] {
  return data.availableModels.filter((m) => typeof m?.modelId === 'string' && m.modelId).map((m) => {
    const levels = m.supportsReasoning === false || !Array.isArray(m.reasoningEfforts) ? [] : m.reasoningEfforts
    const reasoningEfforts = levels.map((level) => normalizeEffortOption(
      m.effortOptions?.find((item) => item.value === level) ?? level,
    )).filter((opt) => opt != null)
    const defaultOption = resolveEffort(reasoningEfforts, m.defaultEffort)
    if (defaultOption) defaultOption.default = true
    return { ...m, name: typeof m.name === 'string' && m.name || m.modelId, supportsReasoningEffort: m.supportsReasoning, reasoningEfforts }
  })
}

type Choice = NonNullable<ChatState['pendingModel']>
function catalogChoice(rows: ModelOption[], choice: Choice | undefined): Choice | undefined {
  if (!choice?.reasoningEffort) return choice
  const row = rows.find((m) => m.modelId === choice.modelId)
  const effort = resolveEffort(row?.reasoningEfforts, choice.reasoningEffort)
  return effort ? { ...choice, reasoningEffort: effort.value } : choice
}

export function validChoice(rows: ModelOption[], choice: Choice) {
  const row = rows.find((m) => m.modelId === choice.modelId && m.available !== false)
  return !!row && (!choice.reasoningEffort || row.reasoningEfforts?.some((opt) => opt.value === choice.reasoningEffort)) &&
    (!choice.contextWindow || contextWindowOptions(row).includes(choice.contextWindow))
}

export function applyCatalog(s: ChatState, set: SetState, data: RuntimeModels) {
  const models = catalogOptions(data)
  const access = modelAccess(s)
  const runtime = viewRuntime(s)
  const saved = !s.sessionId && access.preference ? catalogChoice(models, runtimeDefault(s.hostId, runtime)) : undefined
  const invalid = (choice: Choice) => !validChoice(models, choice) || (!!choice.reasoningEffort && !access.effort)
  const removed = saved && invalid(saved)
  if (removed && s.hostId) setRuntimeDefault(s.hostId, runtime)
  const requested = !s.sessionId ? catalogChoice(models, s.pendingModel) : undefined
  const pending = requested && !invalid(requested) ? requested : undefined
  if (removed || (!s.sessionId && s.pendingModel && !pending)) pushToast('所选模型或档位已不可用，请重新选择')
  const choice = pending ?? (removed ? undefined : saved)
  const currentModelId = choice?.modelId ?? data.currentModelId
  const row = models.find((m) => m.modelId === currentModelId)
  if (row && choice?.contextWindow) row.contextWindowSelection = choice.contextWindow
  const size = activeContextWindow(row)
  const effort = choice ? choice.reasoningEffort : resolveEffort(row?.reasoningEfforts, data.reasoningEffort)?.value ?? data.reasoningEffort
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
  if (!access.read) return Promise.resolve(undefined)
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
    if (current() && !markSessionInUse(get(), set, error)) throw error
    return undefined
  }).finally(() => reads.delete(request))
  reads.set(request, read)
  return read
}
