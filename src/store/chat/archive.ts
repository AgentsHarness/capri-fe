import { paneOf } from '../paneScope'
import { paneService } from '../paneScope'
import type { ArchiveChange } from '../../api/types/session.payloads.generated'
import { archiveMaskFor, pruneSessionLists } from './archiveMask'
import { chatFor } from './store'
import { toastFor } from '../toast'
import { hostRuntimes } from './runtimes'
import type { ChatState } from './types'

export function archiveRuntime(state: ChatState, runtimeId?: string) {
  if (!state.guestIdentity && runtimeId) {
    return hostRuntimes(state)?.find(r => r.available && r.id === runtimeId && r.capabilities.nativeArchive)
  }
}

const success = { archive: '会话已归档', restore: '会话已恢复', delete: '会话已永久删除' }

export const archiveFor = paneService((pane) => {
  const { transport } = paneOf(pane)
  const { pushToast } = toastFor(pane)
  const { useChatStore } = chatFor(pane)
  const archiveMask = archiveMaskFor(pane)

  async function changeArchive(hostId: string, change: ArchiveChange & { action: keyof typeof success }) {
    const current = useChatStore.getState()
    const runtime = archiveRuntime(current, change.runtimeId)
    if (current.hostId !== hostId || !runtime || (change.action === 'delete' && !runtime.capabilities.nativeDelete)) return false
    try {
      await transport.changeArchive(change)
    } catch (err) {
      if (useChatStore.getState().hostId === hostId) pushToast(err instanceof Error ? err.message : String(err))
      return false
    }
    const state = useChatStore.getState()
    if (state.hostId !== hostId || !archiveRuntime(state, change.runtimeId)) return false
    if (change.action === 'archive') {
      archiveMask.markArchived(hostId, change.sessionId)
      if (state.sessionId === change.sessionId) state.resetToEmpty()
      useChatStore.setState(s => pruneSessionLists(s.sessions, s.workspaces, change.sessionId))
      useChatStore.getState().clearCompletedNotice?.(change.sessionId)
    } else {
      archiveMask.clearArchived(hostId, change.sessionId)
    }
    pushToast(success[change.action], { type: 'success' })
    void useChatStore.getState().refreshSessionLists(1, { immediate: true })
    return true
  }

  return { changeArchive }
})

export const { changeArchive } = archiveFor()
