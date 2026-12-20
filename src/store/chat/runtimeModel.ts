import { paneOf } from '../paneScope'
import { paneService } from '../paneScope'
import type { RuntimeModels } from '../../api/rpc/runtimes'
import { resolveEffort } from '../../lib/modelEffort'
import { toastFor } from '../toast'
import { appendEntry, showModelSwitch } from './entries'
import { blockGuestWrite } from './guestMode'
import { activeContextWindow, formatContextWindow, modelLabel, modelTitle } from './model'
import { applyCatalog, modelAccess, modelBusy, modelRows, readModels, validChoice } from './modelCatalog'
import { modelEchoFor } from './modelSwitchEcho'
import { setAgentDefaults } from '../agentDefaults'
import { viewRuntime } from './runtimes'
import type { ChatState, SetState } from './types'
import { markSessionInUse, workspaceScope } from './workspace'

type Choice = NonNullable<ChatState['pendingModel']>
type Result = { warning?: string; models?: RuntimeModels }

function matchesSelection(state: ChatState, choice: Choice) {
  const model = state.models.find((row) => row.modelId === choice.modelId)
  return state.currentModelId === choice.modelId && (!choice.reasoningEffort || state.reasoningEffort === choice.reasoningEffort) &&
    (choice.fast == null || model?.fast === choice.fast) &&
    (!choice.contextWindow || activeContextWindow(model) === choice.contextWindow)
}

// A selection is committed once. Never retry a failed effort with another
// write. Only explicit, confirmed selections update the Hub.
export async function confirmSelection(get: () => ChatState, set: SetState, choice: Choice, result: Result) {
  const { pushToast } = toastFor(get)
  const scope = workspaceScope(get())
  if (result.models) applyCatalog(get(), set, result.models)
  else {
    const fresh = await readModels(get, set).catch((error: unknown) => {
      if (!result.warning) throw error
      return undefined
    })
    if (!fresh && !result.warning) return false
  }
  if (workspaceScope(get()) !== scope) return false
  const warning = result.warning || (!matchesSelection(get(), choice) ? '未能确认所选模型或推理强度，请检查当前模型' : '')
  if (warning) {
    appendEntry(set, { kind: 'session_event', text: warning, warning: true })
    pushToast(warning, { type: 'warning' })
    return false
  }
  return true
}

const writesFor = paneService(() => new Map<string, Promise<void>>())
const draftNoticeFor = paneService(() => ({ id: '' }))

export async function selectRuntimeModel(
  get: () => ChatState, set: SetState, modelId: string, requested?: string,
  opts?: { contextWindow?: number; fast?: boolean },
) {
  const { pushToast, dismissToast } = toastFor(get)
  const { beginModelSwitch, endModelSwitch } = modelEchoFor(get)
  const { transport } = paneOf(get)
  const state = get()
  if (blockGuestWrite(state)) return
  const access = modelAccess(state)
  if (!access.write || modelBusy(state)) {
    pushToast('当前无法切换模型，请检查运行时和会话状态')
    return
  }
  const rows = modelRows(state)
  const row = rows.find((item) => item.modelId === modelId)
  const levels = row?.reasoningEfforts
  const active = state.currentModelId === modelId && resolveEffort(levels, state.reasoningEffort)
  const effort = requested != null ? resolveEffort(levels, requested)?.value ?? requested
    : (active || levels?.find((opt) => opt.default))?.value
  const choice: Choice = { modelId, ...(effort ? { reasoningEffort: effort } : {}), ...opts }
  if (!state.sessionId || state.modelDeferred) {
    const pending = state.pendingModel
    if (row?.supportsFast) choice.fast ??= rows.find(item => item.modelId === state.currentModelId)?.fast
    if (pending?.modelId === modelId && pending.contextWindow) choice.contextWindow ??= pending.contextWindow
  }
  if (!row || !validChoice(rows, choice)) {
    pushToast('模型、推理强度或窗口已不可用，请重新选择')
    return
  }
  const name = modelTitle(rows, row)
  if (!state.sessionId || state.modelDeferred) {
    set({ pendingModel: choice, currentModelId: modelId, modelName: name, reasoningEffort: effort,
      models: state.models.map(model => model.modelId === modelId ? {
        ...model, fast: choice.fast, contextWindowSelection: choice.contextWindow ?? model.contextWindowSelection,
      } : model),
    })
    const notice = draftNoticeFor(get)
    if (notice.id) dismissToast(notice.id)
    const label = modelLabel(name, effort) + (choice.fast ? ' · Fast' : '')
    notice.id = pushToast(`${label} 将在发送时生效`, { type: 'info' })
    return
  }
  const key = workspaceScope(state)
  const sid = state.sessionId
  const current = () => key === workspaceScope(get()) && modelAccess(get()).write
  let confirmed = false
  const run = async () => {
    if (!current() || modelBusy(get()) || !validChoice(modelRows(get()), choice)) return
    const before = get()
    const prevName = before.modelName
    const prev = modelLabel(prevName || '', before.reasoningEffort)
    const window = choice.contextWindow
    beginModelSwitch(sid, modelId, key)
    set({ modelWriting: key, runtimeModelRevision: (before.runtimeModelRevision ?? 0) + 1 })
    const revision = get().runtimeModelRevision
    try {
      const options = choice.fast == null ? window : { fast: choice.fast, contextWindow: window }
      const result = (await (options ? transport.setModel(modelId, effort, sid, options) : transport.setModel(modelId, effort, sid))) ?? {}
      if (!current()) return
      const confirmation = revision !== get().runtimeModelRevision ? { warning: result.warning } : result
      const applied = await confirmSelection(get, set, choice, confirmation)
      if (!current()) return
      if (applied) {
        confirmed = true
        const fast = get().models.find(item => item.modelId === modelId)?.fast
        if (access.preference) setAgentDefaults(state.hostId, viewRuntime(state), { ...choice, fast })
        const from = prevName && prevName !== name ? `从 ${prev} ` : ''
        const suffix = window ? ` · 上下文 ${formatContextWindow(window)}` : fast ? ' · Fast' : ''
        showModelSwitch(set, `模型已${from}切换到 ${modelLabel(name, get().reasoningEffort)}${suffix}`)
      }
      void get().refreshSessionStats?.('correct')
    } catch (error) {
      if (!current() || markSessionInUse(get(), set, error)) return
      await readModels(get, set).catch(() => undefined)
      if (current()) {
        const message = error instanceof Error ? error.message : String(error)
        const uncertain = error instanceof TypeError || /unknown|timeout|aborted|超时|结果未知|断开/i.test(message)
        appendEntry(set, { kind: 'session_event', text: `${uncertain ? '切换结果待核对' : '切换模型失败'}: ${message}`, warning: true })
      }
    } finally {
      endModelSwitch(sid, modelId, key)
    }
  }
  // Serialize rapid clicks in intent order. A queued choice is validated
  // again against the live directory before reaching the peer.
  const writes = writesFor(get)
  const prior = writes.get(key)
  const operation = prior ? prior.then(run) : run()
  writes.set(key, operation)
  try {
    await operation
    return confirmed
  } finally {
    if (writes.get(key) === operation) {
      writes.delete(key)
      if (get().modelWriting === key) set({ modelWriting: undefined })
    }
  }
}
