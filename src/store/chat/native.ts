import { transport } from '../../api/client'
import type { ActionDraft, NativeAction } from '../../api/rpc/native/forms'
import { nativeSections } from '../../api/rpc/providers'
import { piDisplay } from '../../api/rpc/native/pi'
import { useChatStore } from '../chat'
import { useUiStore } from '../ui'
import { commandAccess } from './commandAccess'
import { invalidateCatalogs } from './commandCatalog'
import { extensionScope } from './extensions'
import { hasPendingInteraction } from './pending'
import { currentRuntime, extensionGranted } from './runtimes'
import type { ChatState } from './types'
import { workspaceCan, workspaceScope } from './workspace'

function nativeProvider(state: ChatState) {
  if (!state.cwd || state.historyLoadError || !commandAccess(state).session) return
  const id = currentRuntime(state)?.id
  if (id && Object.hasOwn(nativeSections, id)) return id as keyof typeof nativeSections
}

export function nativeAllowed(state: ChatState, item: NativeAction) {
  return extensionGranted(currentRuntime(state), item.key) && (!item.workspace || workspaceCan(state, item.workspace))
}

export function availableActions(state: ChatState) {
  const provider = nativeProvider(state)
  if (!provider) return []
  return nativeSections[provider].map(section => ({
    name: section.name,
    actions: section.actions.filter(item => nativeAllowed(state, item)),
  })).filter(section => section.actions.length > 0)
}

export function hasActions(state: ChatState, name?: string, action?: string) {
  const provider = nativeProvider(state)
  return !!provider && nativeSections[provider].some(section =>
    (!name || section.name === name) && section.actions.some(item => (!action || action === item.action) && nativeAllowed(state, item)))
}

export function openNative(section?: string, prefill?: { action: string; draft: ActionDraft }) {
  const state = useChatStore.getState()
  if (hasActions(state, section, prefill?.action)) useUiStore.getState().openOverlay({ kind: 'native', scope: extensionScope(state), section, prefill })
}

export function nativeBusy(state: ChatState, action: NativeAction) {
  return !!action.write && !action.live && (!commandAccess(state).idle || !!state.pendingBranch || hasPendingInteraction(state))
}

// Use the composer's existing scoped draft handoff, including its stash for
// unsent text and attachments. An extension cannot submit a prompt from UI.
export function insertPiDraft(scope: string, text: string) {
  const state = useChatStore.getState()
  if (!text || scope !== extensionScope(state) || nativeProvider(state) !== 'pi' || !nativeAllowed(state, piDisplay)) return
  useChatStore.setState({ branchDraft: { scope: workspaceScope(state), text } })
  useUiStore.getState().closeOverlay('native')
}

export async function runNative(scope: string, action: NativeAction, draft: Record<string, string | boolean>, signal?: AbortSignal) {
  const get = useChatStore.getState
  const state = get()
  const provider = nativeProvider(state)
  if (scope !== extensionScope(state) || !provider || !state.sessionId || !nativeAllowed(state, action)) {
    throw new Error('会话或操作权限已变化，请重新打开面板')
  }
  if (nativeBusy(state, action)) throw new Error('请等待当前回合结束')
  const result = await transport.providers[provider].native(action, { sessionId: state.sessionId, cwd: state.cwd }, draft, signal)
  if (scope !== extensionScope(get()) || provider !== nativeProvider(get()) || !nativeAllowed(get(), action)) {
    throw new Error('会话已切换')
  }
  if (action.write && !action.transient) {
    invalidateCatalogs(useChatStore.setState, 'commands', 'skills', 'plugins', 'hooks', 'workflows')
    void get().refreshSessionLists()
  }
  return result
}
