import type { AgentSkill, BillingConfigResponse, ExtensionHook, WorkflowInfo } from '../../api/types'
import type { ExtensionsPayload, SettingsPatch, SettingsPayload } from '../../api/transport'
import type { Extension } from './extensions'
import { grokFeatures } from './providers/grok'

export type SessionSearchHit = {
  sessionId: string
  cwd: string
  summary: string
  updatedAt: string
  score?: number
  matchedFields?: string[]
  snippet?: string
}

type Slot = {
  key: Extension
  session?: boolean
  manage?: boolean
}

export type SettingsSource = {
  path: string
  read: () => Promise<SettingsPayload>
}

export type CatalogData = {
  plugins: ExtensionsPayload
  hooks: { hooks: ExtensionHook[]; projectTrusted?: boolean; loadErrors?: string[] }
  skills: AgentSkill[]
  workflows: WorkflowInfo[]
}

// Each optional integration brings its own wire grant and implementation.
// Shared views consume normalized results, never a provider's transport.
export type RuntimeFeatures = {
  [K in keyof CatalogData]?: Slot & { load: (sessionId: string, cwd?: string) => Promise<CatalogData[K]> }
} & {
  settings?: Slot & SettingsSource
  updateSettings?: Slot & { write: (patch: SettingsPatch) => Promise<SettingsPayload> }
  models?: Slot
  defaultModel?: Slot & { save: (id: string, effort?: string) => Promise<{ warning?: string; reloaded?: boolean }> }
  historySearch?: Slot & { search: (query: string, limit: number) => Promise<{ hits: SessionSearchHit[]; bootstrapping: boolean }> }
  billing?: Slot & { read: (sessionId: string) => Promise<BillingConfigResponse> }
  restart?: Slot & { run: () => Promise<void> }
  mode?: Slot & {
    set: (mode: 'always-approve' | 'auto' | 'normal' | 'default' | 'plan', sessionId?: string) => Promise<unknown>
    togglePlan: (sessionId?: string) => Promise<unknown>
    reset: (sessionId?: string) => Promise<void>
  }
  deviceAgent?: Slot
  scheduler?: Slot
  mcp?: Slot
  agents?: Slot
  personas?: Slot
  memory?: Slot
  plan?: Slot
}

const providers = new Map<string, RuntimeFeatures>([
  ['grok', grokFeatures],
])

export function runtimeFeatures(id?: string) {
  return id ? providers.get(id) : undefined
}
