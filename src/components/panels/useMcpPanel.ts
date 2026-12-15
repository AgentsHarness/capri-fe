import { useCallback, useEffect, useState } from 'react'
import { registerMcpPanelOpener } from '../../commands/grok/commands'
import { useChatStore } from '../../store/chat'
import { extensionScope, feature } from '../../store/chat/extensions'

export function useMcpPanel() {
  const scope = useChatStore(extensionScope)
  const available = useChatStore(s => !!feature(s, 'mcp'))
  const [opened, setOpened] = useState<string>()
  const closeMcp = useCallback(() => setOpened(undefined), [])
  const openMcp = useCallback(() => {
    if (available && scope === extensionScope(useChatStore.getState())) setOpened(scope)
  }, [available, scope])

  useEffect(() => {
    registerMcpPanelOpener(available ? openMcp : null)
    return () => registerMcpPanelOpener(null)
  }, [available, openMcp])

  return { mcpOpen: available && scope === opened, openMcp, closeMcp }
}
