import { usePane } from '../../../hooks/usePane'
import { createContext, useContext, useMemo } from 'react'
import { currentFeature, extensionScope, settingsView } from '../../../store/chat/extensions'
import { currentRuntime } from '../../../store/chat/runtimes'

/** The settings panel and its import dialogs edit the same device-level catalog. */
export const ModelSettingsTarget = createContext<{ runtimeId: string } | null>(null)

/** Batch imports and renames can span a host change. Recheck each step against the opening scope. */
export function useModelAccess() {
  const { useChatStore } = usePane()
  const target = useContext(ModelSettingsTarget)
  const scope = useChatStore(s => extensionScope(target ? settingsView(s, target.runtimeId) : s))
  return useMemo(() => {
    const get = target ? () => settingsView(useChatStore.getState(), target.runtimeId) : useChatStore.getState
    const write = currentFeature(get, 'manageModels', scope)
    return {
      read: currentFeature(get, 'models', scope),
      write,
      defaults: currentFeature(get, 'defaultModel', scope),
      invalidate() {
        if (!write()) return
        if (target && currentRuntime(useChatStore.getState())?.id !== target.runtimeId) return
        useChatStore.setState(s => ({ runtimeModelRevision: (s.runtimeModelRevision ?? 0) + 1 }))
      },
    }
  }, [useChatStore, scope, target])
}
