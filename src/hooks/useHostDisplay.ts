import { usePane } from './usePane'
import { useState } from 'react'
import { shallow } from 'zustand/shallow'
import { activeRuntimeScope, hostDisconnected } from '../store/chat/runtimes'
import type { ChatState } from '../store/chat/types'
import { workspaceCwd } from '../store/chat/workspace'

export function hostDisplayScope(state: ChatState) {
  return JSON.stringify([state.mode, state.selectedHostId, state.guestIdentity?.guest?.id,
    activeRuntimeScope(state), workspaceCwd(state)])
}

export function useHostDisplay<Value>(value: Value) {
  const { useChatStore } = usePane()
  const scope = useChatStore(hostDisplayScope)
  const disconnected = useChatStore(hostDisconnected)
  const [last, setLast] = useState<{ scope: string; value: Value } | undefined>(() => disconnected ? undefined : { scope, value })
  if (disconnected) {
    if (last?.scope === scope) return last.value
    if (last) setLast(undefined)
  } else if (scope !== last?.scope || !shallow(last.value, value)) {
    setLast({ scope, value })
  }
  return value
}
