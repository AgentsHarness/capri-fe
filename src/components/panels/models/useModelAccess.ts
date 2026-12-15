import { useMemo } from 'react'
import { useChatStore } from '../../../store/chat'
import { currentFeature, extensionScope } from '../../../store/chat/extensions'

/** Batch imports and renames can span a host change. Recheck each step against the opening scope. */
export function useModelAccess() {
  const scope = useChatStore(extensionScope)
  return useMemo(() => ({
    read: currentFeature(useChatStore.getState, 'models', scope),
    write: currentFeature(useChatStore.getState, 'manageModels', scope),
    defaults: currentFeature(useChatStore.getState, 'defaultModel', scope),
  }), [scope])
}
