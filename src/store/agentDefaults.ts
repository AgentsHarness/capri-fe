import { useShallow } from 'zustand/react/shallow'
import { transport } from '../api/client'
import { isGuestActive } from './chat/guestMode'
import { usePins, writeHubPreferences } from './historyPins'
import { agentDefaultKey, modelChoice, reuseLastSelection, type ModelChoice, type PrefsEntries } from './prefsEntries'

type Defaults = { permission?: string } & (
  | ModelChoice
  | { modelId?: undefined; reasoningEffort?: never }
)

function readDefaults(entries: PrefsEntries, hostId: string | undefined, runtimeId: string): Defaults | undefined {
  if (!hostId || !runtimeId || isGuestActive() || !transport.prefsOrigin?.() || !reuseLastSelection(entries)) return
  const entry = entries[agentDefaultKey(hostId, runtimeId, 'permission')]
  const permission = entry && !entry.d ? entry.v || undefined : undefined
  const model = modelChoice(entries[agentDefaultKey(hostId, runtimeId, 'model')])
  if (!permission && !model) return
  return model ? { permission, ...model } : { permission }
}

export function useAgentDefaults(hostId: string | undefined, runtimeId: string) {
  return usePins(useShallow(state => readDefaults(state.entries, hostId, runtimeId)))
}

export function agentDefaults(hostId: string | undefined, runtimeId: string): Defaults | undefined {
  return readDefaults(usePins.getState().entries, hostId, runtimeId)
}

export function setAgentDefaults(hostId: string | undefined, runtimeId: string, patch: Defaults) {
  if (!hostId || !runtimeId || !reuseLastSelection(usePins.getState().entries)) return
  const changes: Record<string, string | null> = {}
  if ('permission' in patch) changes[agentDefaultKey(hostId, runtimeId, 'permission')] = patch.permission || null
  if ('modelId' in patch) {
    changes[agentDefaultKey(hostId, runtimeId, 'model')] = patch.modelId
      ? JSON.stringify({ modelId: patch.modelId, reasoningEffort: patch.reasoningEffort, contextWindow: patch.contextWindow, fast: patch.fast }) : null
  }
  writeHubPreferences(changes)
}
