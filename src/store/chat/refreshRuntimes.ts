import { paneService } from '../paneScope'
import type { RuntimeStatus } from '../../api/hostSettings'
import { chatFor } from './store'
import { hostRuntimes, runtimeCatalog } from './runtimes'

export const runtimeStatusFor = paneService((pane) => {
  const { useChatStore } = chatFor(pane)

  function applyRuntimeStatus(status: RuntimeStatus) {
    const state = useChatStore.getState()
    const hostId = state.hostId
    const previous = hostRuntimes(state)
    if (!hostId || status.hostId !== hostId || !previous || state.guestIdentity || state.hostUpgradeRequired) return
    const catalog = runtimeCatalog(hostId, status.runtimes, status.defaultRuntimeId)
    if (previous.some(row => !catalog.runtimes?.some(agent => agent.id === row.id))) return
    const hasNewAgents = (catalog.runtimes?.length ?? 0) > previous.length
    if (catalog.runtimes?.some(agent => agent.id === state.runtimeChoice)) catalog.runtimeChoice = state.runtimeChoice
    const recovered = !previous.length && hasNewAgents && status.ready && state.conn === 'error'
    useChatStore.setState({ ...catalog, ...(recovered ? { conn: 'ready', phaseText: '就绪' } : {}) })
    if (recovered) state.setLayerError('host', undefined)
    if (hasNewAgents) void state.refreshSessions()
  }

  return { applyRuntimeStatus }
})

export const { applyRuntimeStatus } = runtimeStatusFor()
