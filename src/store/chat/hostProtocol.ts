import { supportsHost } from '../../api/hostProtocol'
import type { HostStatus } from '../../api/types/events'
import { resetSessionState } from './reset'
import { streamFor } from './stream'
import type { ChatState, SetState } from './types'

export function requireHostUpgrade(set: SetState, state: ChatState) {
  const { clearStreamBuf } = streamFor(set)
  if (state.hostUpgradeRequired) return
  state.stopTopTaskPolling?.()
  clearStreamBuf()
  resetSessionState(set, {
    hostUpgradeRequired: true, conn: 'error', phaseText: 'Host 需要升级',
    runtimeHost: undefined, runtimeChoice: undefined, runtimes: undefined, deviceAgent: undefined,
    workspace: undefined, workspaceEpoch: (state.workspaceEpoch ?? 0) + 1,
    sessions: [], workspaces: [], workspaceLoading: false, emptyCwdByHost: state.emptyCwdByHost,
    ...(state.guestIdentity ? { sessionId: state.sessionId, cwd: state.cwd } : {}),
  })
}

export function acceptHost(set: SetState, state: ChatState, snapshot: Pick<HostStatus, 'capabilityVersion' | 'runtimes'>) {
  if (!supportsHost(snapshot)) {
    requireHostUpgrade(set, state)
    return false
  }
  if (state.hostUpgradeRequired) set({ hostUpgradeRequired: false, conn: 'ready', phaseText: '就绪' })
  return true
}
