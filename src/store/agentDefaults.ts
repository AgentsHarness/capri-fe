import { useShallow } from 'zustand/react/shallow'
import { transport } from '../api/client'
import { isGuestActive } from './chat/guestMode'
import { usePins, writeHubPreferences } from './historyPins'
import { agentDefaultKey, modelChoice, type PrefsEntries } from './prefsEntries'

type Defaults = { permission?: string } & (
  | { modelId: string; reasoningEffort?: string }
  | { modelId?: undefined; reasoningEffort?: never }
)

function readDefaults(entries: PrefsEntries, hostId: string | undefined, runtimeId: string): Defaults | undefined {
  if (!hostId || !runtimeId || isGuestActive() || !transport.prefsOrigin?.()) return
  const entry = entries[agentDefaultKey(hostId, runtimeId, 'permission')]
  const permission = entry && !entry.d ? entry.v || undefined : undefined
  const model = modelChoice(entries[agentDefaultKey(hostId, runtimeId, 'model')])
  if (!permission && !model) return
  return model ? { permission, modelId: model.modelId, reasoningEffort: model.reasoningEffort } : { permission }
}

export function useAgentDefaults(hostId: string | undefined, runtimeId: string) {
  return usePins(useShallow(state => readDefaults(state.entries, hostId, runtimeId)))
}

export function agentDefaults(hostId: string | undefined, runtimeId: string): Defaults | undefined {
  return readDefaults(usePins.getState().entries, hostId, runtimeId)
}

export function setAgentDefaults(hostId: string, runtimeId: string, patch: Defaults) {
  if (!hostId || !runtimeId) return
  const changes: Record<string, string | null> = {}
  if ('permission' in patch) changes[agentDefaultKey(hostId, runtimeId, 'permission')] = patch.permission || null
  if ('modelId' in patch) {
    changes[agentDefaultKey(hostId, runtimeId, 'model')] = patch.modelId
      ? JSON.stringify({ modelId: patch.modelId, reasoningEffort: patch.reasoningEffort }) : null
  }
  writeHubPreferences(changes)
}
