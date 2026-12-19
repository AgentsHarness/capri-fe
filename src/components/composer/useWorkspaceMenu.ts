import { usePane } from '../../hooks/usePane'
import { useCallback, useState, type SetStateAction } from 'react'
import { hostDisconnected } from '../../store/chat/runtimes'
import { workspaceScope } from '../../store/chat/workspace'

// 切换会话时同步关闭菜单，避免上个会话的菜单触发新会话的 Agent 请求。
export function useWorkspaceMenu() {
  const { useChatStore } = usePane()
  const scope = useChatStore(workspaceScope)
  const [owner, setOwner] = useState<string>()
  const disconnected = useChatStore(hostDisconnected)
  const open = !disconnected && owner !== undefined && owner === scope
  if (owner !== undefined && !open) setOwner(undefined)
  const setOpen = useCallback((value: SetStateAction<boolean>) => {
    setOwner(previous => {
      const next = typeof value === 'function' ? value(previous === scope) : value
      return next ? scope : undefined
    })
  }, [scope])
  return [open, setOpen] as const
}
