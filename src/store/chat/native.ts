import { paneOf } from '../paneScope'
import { paneService } from '../paneScope'
import type { Transport } from '../../api/client'
import { native, type NativeAction } from '../../api/rpc/native'
import { chatFor } from './store'
import { commandAccess } from './commandAccess'
import { extensionScope } from './extensions'
import { hasPendingInteraction } from './pending'
import { currentRuntime, extensionGranted } from './runtimes'
import type { ChatState } from './types'
import { markSessionInUse, workspaceCan } from './workspace'

type NativeProviderKey = {
  [K in keyof Transport['providers']]: Transport['providers'][K] extends { native: unknown } ? K : never
}[keyof Transport['providers']]

const NATIVE_PROVIDERS = new Set(Object.values(native).map(item => item.key.split('.')[0]))

function nativeProvider(state: ChatState): NativeProviderKey | undefined {
  if (!state.cwd || state.historyLoadError || !commandAccess(state).session) return
  const id = currentRuntime(state)?.id
  if (id && NATIVE_PROVIDERS.has(id)) return id as NativeProviderKey
}

export function nativeAllowed(state: ChatState, item: NativeAction) {
  const runtime = currentRuntime(state)
  return !!runtime && item.key.startsWith(runtime.id + '.') && extensionGranted(runtime, item.key) && !!nativeProvider(state) &&
    (!item.workspace || workspaceCan(state, item.workspace))
}

export function nativeScope(state: ChatState, item: NativeAction) {
  return nativeAllowed(state, item) ? extensionScope(state) : undefined
}

export function nativeBusy(state: ChatState, action: NativeAction) {
  return !!action.write && !action.live && (!commandAccess(state).idle || !!state.pendingBranch || hasPendingInteraction(state))
}

export const nativeFor = paneService((pane) => {
  const { transport } = paneOf(pane)
  const { useChatStore } = chatFor(pane)

  async function runNative(scope: string, action: NativeAction, params: Record<string, unknown> = {}, signal?: AbortSignal) {
    const get = useChatStore.getState
    const state = get()
    const provider = nativeProvider(state)
    if (!provider || !state.sessionId || scope !== nativeScope(state, action)) throw new Error('会话或操作权限已变化')
    if (nativeBusy(state, action)) throw new Error('请等待当前回合结束')
    const target = { sessionId: state.sessionId, cwd: state.cwd }
    let result: unknown
    try {
      result = await transport.providers[provider].native(action, target, params, signal)
    } catch (error) {
      const current = get()
      if (!signal?.aborted && scope === nativeScope(current, action)) {
        markSessionInUse(current, useChatStore.setState, error)
      }
      throw error
    }
    if (scope !== nativeScope(get(), action)) throw new Error('会话已切换')
    return result
  }

  return { runNative }
})

export const { runNative } = nativeFor()
