import { transport } from '../../api/client'
import type { RuntimeModels } from '../../api/rpc/runtimes'
import { pushToast } from '../toast'
import { appendEntry } from './entries'
import { blockGuestWrite } from './guestMode'
import { activeContextWindow, formatContextWindow, modelLabel, modelTitle } from './model'
import { applyCatalog, modelAccess, modelBusy, modelRows, readModels, validChoice } from './modelCatalog'
import { beginModelSwitch, endModelSwitch } from './modelSwitchEcho'
import { setRuntimeDefault, viewRuntime } from './runtimes'
import type { ChatState, SetState } from './types'
import { workspaceScope } from './workspace'

type Choice = NonNullable<ChatState['pendingModel']>
type Result = { warning?: string; models?: RuntimeModels }

function matchesSelection(state: ChatState, choice: Choice) {
  const model = state.models.find((row) => row.modelId === choice.modelId)
  return state.currentModelId === choice.modelId && (!choice.reasoningEffort || state.reasoningEffort === choice.reasoningEffort) &&
    (!choice.contextWindow || activeContextWindow(model) === choice.contextWindow)
}

function remember(s: ChatState, choice: Choice) {
  if (!choice.asDefault || !s.hostId || !modelAccess(s).preference) return
  const { modelId, reasoningEffort, contextWindow } = choice
  setRuntimeDefault(s.hostId, viewRuntime(s), { modelId, reasoningEffort, contextWindow })
  pushToast('已设为此设备新对话的默认模型（当前浏览器）')
}

// A selection is committed once. Never retry a failed effort with another
// write, and never persist an unconfirmed result as a browser preference.
export async function confirmSelection(get: () => ChatState, set: SetState, choice: Choice, result: Result) {
  const scope = workspaceScope(get())
  if (result.models) applyCatalog(get(), set, result.models)
  else if (!modelAccess(get()).snapshot) {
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
  remember(get(), choice)
  return true
}

const writes = new Map<string, Promise<void>>()

export async function selectRuntimeModel(
  get: () => ChatState, set: SetState, modelId: string, requested?: string,
  opts?: { asDefault?: boolean; contextWindow?: number }, creating = false,
) {
  const state = get()
  const blocked = (s: ChatState) => modelBusy(creating ? { ...s, newSessionPending: false } : s)
  if (blockGuestWrite(state)) return
  const access = modelAccess(state)
  if (!access.write || blocked(state)) {
    pushToast('当前无法切换模型，请检查运行时和会话状态')
    return
  }
  const rows = modelRows(state)
  const row = rows.find((item) => item.modelId === modelId)
  const active = state.currentModelId === modelId && row?.reasoningEfforts?.find((opt) => opt.value === state.reasoningEffort)
  const effort = requested ?? (active || row?.reasoningEfforts?.find((opt) => opt.default))?.value
  const choice: Choice = { modelId, ...(effort ? { reasoningEffort: effort } : {}), ...opts }
  if (!row || !validChoice(rows, choice)) {
    pushToast('模型、推理强度或窗口已不可用，请重新选择')
    return
  }
  const name = modelTitle(rows, row)
  if (!state.sessionId) {
    set({ pendingModel: choice, currentModelId: modelId, modelName: name, reasoningEffort: effort,
      ...(choice.contextWindow ? { models: state.models.map((m) => m.modelId === modelId ? { ...m, contextWindowSelection: choice.contextWindow } : m) } : {}),
    })
    pushToast(`${modelLabel(name, effort)} 将在新对话生效`, { type: 'info' })
    return
  }
  const key = workspaceScope(state)
  const sid = state.sessionId
  const current = () => key === workspaceScope(get()) && modelAccess(get()).write
  let confirmed = false
  const run = async () => {
    if (!current() || blocked(get()) || !validChoice(modelRows(get()), choice)) return
    const before = get()
    const prevName = before.modelName
    const prev = modelLabel(prevName || '', before.reasoningEffort)
    const window = choice.contextWindow
    beginModelSwitch(sid, modelId, key)
    set({ modelWriting: key, runtimeModelRevision: (before.runtimeModelRevision ?? 0) + 1 })
    const revision = get().runtimeModelRevision
    try {
      const result = (await (window ? transport.setModel(modelId, effort, sid, window) : transport.setModel(modelId, effort, sid))) ?? {}
      if (!current()) return
      // Legacy ACP's atomic success has no separate read endpoint.
      if (access.snapshot && !result.models && !result.warning && revision === get().runtimeModelRevision) {
        set({ currentModelId: modelId, modelName: name, reasoningEffort: effort,
          ...(window ? { models: get().models.map((m) => m.modelId === modelId ? { ...m, contextWindowSelection: window } : m),
            usage: { used: get().usage?.used, size: window } } : {}),
        })
      }
      const confirmation = revision !== get().runtimeModelRevision && !access.snapshot ? { warning: result.warning } : result
      const applied = await confirmSelection(get, set, choice, confirmation)
      if (!current()) return
      if (applied) {
        confirmed = true
        const from = prevName && prevName !== name ? `从 ${prev} ` : ''
        const suffix = window ? ` · 上下文 ${formatContextWindow(window)}` : ''
        appendEntry(set, { kind: 'session_event', text: `模型已${from}切换到 ${modelLabel(name, get().reasoningEffort)}${suffix}`, warning: true })
      }
      void get().refreshSessionStats?.('correct')
    } catch (error) {
      if (!current()) return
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
