import { paneOf } from '../paneScope'
import { paneService } from '../paneScope'
import type { RuntimeModels } from '../../api/rpc/runtimes'
import type { ModelOption } from '../../api/types'
import { resolveEffort } from '../../lib/modelEffort'
import { toastFor } from '../toast'
import { activeContextWindow, contextWindowOptions, modelTitle, normalizeEffortOption } from './model'
import { usePins } from '../historyPins'
import { rememberedModel } from '../prefsEntries'
import { agentDefaults } from '../agentDefaults'
import { currentRuntime, viewRuntime } from './runtimes'
import { turnIsLive } from './turnStatus'
import type { ChatState, SetState } from './types'
import { markSessionInUse, sessionInUse, workspaceScope } from './workspace'

export function modelAccess(s: ChatState) {
  const caps = s.guestIdentity ? undefined : currentRuntime(s)?.capabilities
  const change = caps?.modelSwitch === true
  const preview = caps?.modelPreview === true
  const read = s.sessionId ? caps?.modelCatalog === true && !sessionInUse(s) : preview
  const write = read && change
  return {
    read, write,
    effort: write && caps?.reasoningEffort === true,
    preference: s.mode === 'hub' && change && caps?.modelPreference === true,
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

export function imageInputSupport(s: ChatState): boolean | undefined {
  if (s.guestIdentity || (s.conn !== 'ready' && s.conn !== 'busy')) return false
  const caps = currentRuntime(s)?.capabilities
  if (caps?.images !== true) return false
  const loaded = s.modelCatalogScope === workspaceScope(s)
  const negotiated = loaded ? s.modelImages : undefined
  if (caps.imageHandshake) {
    // 草稿态按预览目录判断；会话建立后 Host 会按实际握手复核。
    if (!loaded && modelAccess(s).read) return undefined
    if (negotiated !== true || (!s.sessionId && !caps.modelPreview)) return false
  }
  return negotiated !== false && activeModel(s)?.supportsImages !== false
}

export function canUseImages(s: ChatState) {
  return imageInputSupport(s) === true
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
    (choice.fast == null || row.supportsFast === true) &&
    (!choice.contextWindow || contextWindowOptions(row).includes(choice.contextWindow))
}

/** 同一 Agent 在不同设备上可用的模型、档位和窗口可能不同。 */
export function preferredModel(s: ChatState, models?: ModelOption[]): Choice | undefined {
  if (s.sessionId) return
  const access = modelAccess(s)
  if (!access.write) return
  const runtimeId = viewRuntime(s)
  const defaults = agentDefaults(s.hostId, runtimeId)
  const saved: Choice | undefined = defaults?.modelId
    ? { modelId: defaults.modelId, reasoningEffort: defaults.reasoningEffort, contextWindow: defaults.contextWindow, fast: defaults.fast }
    : access.preference ? rememberedModel(usePins.getState().entries, runtimeId) : undefined
  if (!saved || !models) return saved
  const row = models.find(m => m.modelId === saved.modelId && m.available !== false)
  if (!row) return
  const levels = access.effort ? row.reasoningEfforts : undefined
  const effort = resolveEffort(levels, saved.reasoningEffort)
  if (defaults?.reasoningEffort && !effort) return
  return {
    modelId: saved.modelId,
    fast: row.supportsFast ? saved.fast : undefined,
    reasoningEffort: effort?.value,
    contextWindow: saved.contextWindow && contextWindowOptions(row).includes(saved.contextWindow) ? saved.contextWindow : undefined,
  }
}

export function applyCatalog(s: ChatState, set: SetState, data: RuntimeModels) {
  const { pushToast } = toastFor(set)
  const models = catalogOptions(data)
  const requested = !s.sessionId || data.deferred ? catalogChoice(models, s.pendingModel) : undefined
  if (requested && (!validChoice(models, requested) || (requested.reasoningEffort && !modelAccess(s).effort))) pushToast('所选模型或档位已不可用，请重新选择')
  const choice = requested ?? preferredModel(s, models)
  const currentModelId = choice?.modelId ?? data.currentModelId
  const row = models.find((m) => m.modelId === currentModelId)
  if (row?.supportsFast) row.fast = choice?.fast ?? data.fast ?? false
  if (row && choice?.contextWindow) row.contextWindowSelection = choice.contextWindow
  const size = activeContextWindow(row)
  const effort = choice ? choice.reasoningEffort : resolveEffort(row?.reasoningEfforts, data.reasoningEffort)?.value ?? data.reasoningEffort
  set({ models, currentModelId, modelName: row ? modelTitle(models, row) : currentModelId,
    reasoningEffort: row?.supportsReasoningEffort === false ? undefined : effort || undefined,
    pendingModel: requested, modelDeferred: data.deferred, modelLoadedRevision: s.runtimeModelRevision, modelCatalogScope: workspaceScope(s), modelImages: data.supportsImages,
    ...(s.sessionId && size ? {
      usage: { used: s.usage?.used, size },
      ...(s.sessionStatus && size !== s.usage?.size ? { sessionStatus: { ...s.sessionStatus, contextWindowSize: size, usedPercent: undefined } } : {}),
    } : {}),
  })
}

const readsFor = paneService(() => new Map<string, Promise<RuntimeModels | undefined>>())

export async function restoreModelName(get: () => ChatState, set: SetState) {
  const { transport } = paneOf(get)
  const state = get()
  const id = state.currentModelId
  if (!id || !state.sessionId || currentRuntime(state)?.capabilities.modelPreview !== true) return
  const scope = workspaceScope(state)
  const data = await transport.runtimeModels(viewRuntime(state))
  const now = get()
  if (workspaceScope(now) !== scope || now.currentModelId !== id || now.modelWriting ||
    now.modelCatalogScope === scope || (now.modelName && now.modelName !== id)) return
  const rows = catalogOptions(data)
  const row = rows.find(model => model.modelId === id)
  if (row?.name) set({ modelName: modelTitle(rows, row) })
}

export function readModels(get: () => ChatState, set: SetState) {
  const { transport } = paneOf(get)
  const state = get()
  const access = modelAccess(state)
  if (!access.read) return Promise.resolve(undefined)
  const key = workspaceScope(state)
  const revision = state.runtimeModelRevision
  const request = JSON.stringify([key, revision])
  const reads = readsFor(get)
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
