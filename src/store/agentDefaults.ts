import { create } from 'zustand'
import { KEY } from '../lib/keys'
import { loadJSON, saveJSON } from '../lib/storage'

interface Defaults {
  modelId?: string
  permission?: string
}

type Entries = Record<string, Defaults>

function loadDefaults() {
  const entries: Entries = {}
  for (const [key, value] of Object.entries(loadJSON<Entries>(KEY.agentDefaults, {}) ?? {})) {
    if (!key.startsWith('[') || !value) continue
    entries[key] = {
      modelId: typeof value.modelId === 'string' ? value.modelId : undefined,
      permission: typeof value.permission === 'string' ? value.permission : undefined,
    }
  }
  return entries
}

const useDefaults = create<Entries>(() => loadDefaults())

export function useAgentDefaults(hostId: string | undefined, runtimeId: string) {
  return useDefaults(entries => entries[JSON.stringify([hostId, runtimeId])])
}

export function agentDefaults(hostId: string | undefined, runtimeId: string): Defaults | undefined {
  return useDefaults.getState()[JSON.stringify([hostId, runtimeId])]
}

export function setAgentDefaults(hostId: string, runtimeId: string, patch: Defaults) {
  const key = JSON.stringify([hostId, runtimeId])
  const entries = useDefaults.getState()
  const next = { ...entries, [key]: { ...entries[key], ...patch } }
  if (!next[key].modelId && !next[key].permission) delete next[key]
  saveJSON(KEY.agentDefaults, next)
  useDefaults.setState(next, true)
}
