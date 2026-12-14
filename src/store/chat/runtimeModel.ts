import { transport } from '../../api/client'
import { pushToast } from '../toast'
import type { ChatState, SetState } from './types'
import { runtimeScope, setRuntimeDefault, viewRuntime } from './runtimes'
import { captureAsyncScope, isAsyncScopeCurrent } from './globals'
import { blockGuestWrite } from './guestMode'

// Menu clicks and slash commands use the same selection, including before
// the first prompt. Only the current view may consume an asynchronous reply.
export async function selectRuntimeModel(
  get: () => ChatState, set: SetState, runtimeId: string, sessionId: string | undefined,
  modelId: string, reasoningEffort?: string, asDefault = false,
) {
  const state = get()
  if (blockGuestWrite(state)) return
  if (state.conn === 'busy' || state.newSessionPending || state.historyLoading) {
    pushToast('请在会话空闲时切换模型')
    return
  }
  const scope = captureAsyncScope(get, sessionId)
  const choice = { modelId, reasoningEffort }
  const save = () => {
    if (asDefault && state.hostId) {
      setRuntimeDefault(state.hostId, runtimeId, choice)
      pushToast('已设为此设备新对话的默认模型（当前浏览器）')
    }
  }
  if (!sessionId) {
    set({ pendingModel: choice })
    save()
    return
  }
  const current = () => isAsyncScopeCurrent(get, scope) && viewRuntime(get()) === runtimeId
  try {
    await transport.setModel(modelId, reasoningEffort, sessionId)
    if (!current()) return
    save()
    const key = runtimeScope(scope.hostId, runtimeId, sessionId)
    const model = get().runtimeModels?.key === key
      ? get().runtimeModels?.data.availableModels.find((item) => item.modelId === modelId) : undefined
    const name = model?.name || modelId
    set({ modelName: name, reasoningEffort })
    get().appendLocalEntry({ kind: 'session_event', text: `模型已切换到 ${name}${reasoningEffort ? ` (${reasoningEffort})` : ''}` })
    void get().refreshSessionStats()
  } catch (error) {
    if (current()) pushToast(error instanceof Error ? error.message : '切换模型失败')
  } finally {
    // The provider may have switched models even if it rejected the effort.
    if (current()) set((s) => ({ runtimeModelRevision: (s.runtimeModelRevision ?? 0) + 1 }))
  }
}
