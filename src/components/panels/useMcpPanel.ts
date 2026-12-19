import { usePane } from '../../hooks/usePane'
import { useCallback, useEffect, useState } from 'react'
import { catalogsFor } from '../../commands/catalogs'
import { extensionScope, feature } from '../../store/chat/extensions'

export function useMcpPanel() {
  const { paneScope, useChatStore } = usePane()
  const { registerMcpPanelOpener } = catalogsFor(paneScope)
  const scope = useChatStore(extensionScope)
  const available = useChatStore(s => !!feature(s, 'mcp'))
  const [opened, setOpened] = useState<string>()
  const closeMcp = useCallback(() => setOpened(undefined), [])
  const openMcp = useCallback(() => {
    if (available && scope === extensionScope(useChatStore.getState())) setOpened(scope)
  }, [useChatStore, available, scope])

  useEffect(() => {
    registerMcpPanelOpener(available ? openMcp : null)
    return () => registerMcpPanelOpener(null)
  }, [registerMcpPanelOpener, available, openMcp])

  return { mcpOpen: available && scope === opened, openMcp, closeMcp }
}
