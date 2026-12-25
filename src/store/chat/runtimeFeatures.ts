import { paneService, type PaneOwner } from '../paneScope'
import type { AgentSkill, ContentBlock } from '../../api/types'
import type { DSHTeamChange, DSHTeamState, Target } from '../../api/types/session.payloads.generated'
import type {
  AgentRow, CustomModelConfig, CustomModelFilters, ExtensionHook, InboxItem, MemoryForgetResult,
  MemoryToggleResult, PersonaRow, RuntimePermissionsData, RuntimeSettingsData, SessionDiffFile, WorkflowInfo,
} from '../../api/types/extensions'
import type { ExtensionsPayload, McpListServer, SettingsPatch, SettingsPayload } from '../../api/transport'
import type { MemoryCommandOutcome, MemoryListing } from '../../lib/memory'
import type { Extension } from './extensions'
import type { RuntimeInfo } from '../../api/rpc/runtimes'
import { catalogPluginActions, genericCatalogFeatures } from './providers/catalog'
import { dshFeatures } from './providers/dsh'
import { codexCatalogs } from './providers/codexCatalogs'
import { grokFeatures } from './providers/grok'
import { piFeatures } from './providers/pi'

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
  requires?: Extension
  workspaceWrite?: boolean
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
  models?: Slot & {
    list: () => Promise<CustomModelConfig[]>
    listFromHost: (hostId: string) => Promise<CustomModelConfig[]>
    filters: () => Promise<CustomModelFilters>
  }
  manageModels?: Slot & {
    upsert: (config: CustomModelConfig) => Promise<unknown>
    remove: (id: string) => Promise<{ defaultCleared?: boolean }>
    setFilters: (filters: CustomModelFilters) => Promise<unknown>
  }
  defaultModel?: Slot & { save: (id: string, effort?: string) => Promise<{ warning?: string; reloaded?: boolean }> }
  historySearch?: Slot & { search: (query: string, limit: number) => Promise<{ hits: SessionSearchHit[]; bootstrapping: boolean }> }
  restart?: Slot & { run: () => Promise<void> }
  mode?: Slot & {
    set: (mode: 'always-approve' | 'auto' | 'normal' | 'default' | 'plan', sessionId?: string) => Promise<unknown>
    togglePlan: (sessionId?: string) => Promise<unknown>
    reset: (sessionId?: string) => Promise<void>
  }
  deviceAgent?: Slot
  scheduler?: Slot & { remove: (sessionId: string, taskId: string) => Promise<unknown> }
  recap?: Slot & { request: (sessionId: string) => Promise<unknown> }
  btw?: Slot & { ask: (sessionId: string, question: string) => Promise<string> }
  mcp?: Slot & { list: (sessionId?: string, cwd?: string) => Promise<McpListServer[]> }
  manageMcp?: Slot & {
    idle?: boolean
    toggle: (name: string, enabled: boolean, target?: Target) => Promise<unknown>
    toggleTool?: (server: string, tool: string, enabled: boolean, target?: Target) => Promise<unknown>
  }
  agents?: Slot & { list: (cwd?: string, sessionId?: string) => Promise<AgentRow[]> }
  manageAgents?: Slot & {
    setDefault: (name: string) => Promise<void>
    toggle: (name: string, enabled: boolean) => Promise<void>
  }
  personas?: Slot & { list: (cwd?: string, sessionId?: string) => Promise<PersonaRow[]> }
  managePersonas?: Slot & {
    create: (params: {
      name: string; description: string; instructions: string; scope: 'user' | 'project'; cwd?: string; sessionId?: string
    }) => Promise<void>
    remove: (path: string, cwd?: string, sessionId?: string) => Promise<void>
  }
  memory?: Slot & { list: (sessionId: string) => Promise<MemoryListing> }
  memoryPreview?: Slot & { read: (path: string) => Promise<{ content: string }> }
  manageMemory?: Slot & {
    toggle: (sessionId: string, enabled: boolean) => Promise<MemoryToggleResult>
    forget: (sessionId: string, path: string, contentHash: string) => Promise<MemoryForgetResult>
    dream: (sessionId: string) => Promise<MemoryCommandOutcome>
    flush: (sessionId: string) => Promise<MemoryCommandOutcome>
    rewrite: (sessionId: string, note: string, context: string) => Promise<string>
  }
  plan?: Slot & { read: (sessionId: string, cwd: string) => Promise<string> }
  team?: Slot & { read: (target: Target) => Promise<DSHTeamState> }
  manageTeam?: Slot & { update: (target: Target, change: DSHTeamChange, key?: string) => Promise<DSHTeamState> }
  manageHooks?: Slot & { change: (sessionId: string, hook?: ExtensionHook) => Promise<unknown> }
  managePlugins?: Slot & {
    idle?: boolean
    toggle?: (params: { sessionId: string; name: string; id?: string; enabled: boolean; cwd?: string }) => Promise<unknown>
    checkUpdates?: (params: { sessionId: string; cwd?: string }) => Promise<ExtensionsPayload>
    update?: (params: { sessionId: string; cwd?: string; targets: string[] }) => Promise<unknown>
  }
  inbox?: Slot & { list: (sessionId: string, cwd?: string) => Promise<InboxItem[]> }
  manageInbox?: Slot & {
    setDelivery: (sessionId: string, id: string, delivery: 'steer' | 'queue', cwd?: string) => Promise<unknown>
    cancel: (sessionId: string, id: string, cwd?: string) => Promise<unknown>
  }
  runtimeSettings?: Slot & { read: () => Promise<RuntimeSettingsData> }
  changes?: Slot & { load: (sessionId: string, cwd?: string) => Promise<SessionDiffFile[]> }
  permissions?: Slot & { list: (sessionId: string, cwd?: string) => Promise<RuntimePermissionsData> }
  managePermissions?: Slot & {
    remove: (sessionId: string, id: string, cwd?: string) => Promise<unknown>
    update?: (sessionId: string, id: string, patch: { ruleAction?: string; resource?: string }, cwd?: string) => Promise<unknown>
    clearSession: (sessionId: string, cwd?: string) => Promise<unknown>
  }
  skillInput?: Slot & {
    commandPrefix?: string
    // Without a native block encoder, resolve the exact registered skill command.
    blocks?: (skill: AgentSkill, args: string) => [{ type: 'text'; text: string }, ...ContentBlock[]]
  }
  manageSkills?: Slot & {
    idle?: boolean
    toggle: (params: { sessionId: string; name: string; id?: string; enabled: boolean; cwd?: string }) => Promise<unknown>
  }
  manageWorkflows?: Slot & {
    control: (name: string, action: 'pause' | 'resume' | 'stop') => { prompt: string; status: string }
  }
}

const featuresFor = paneService(({ transport }) => {
  const overrides = new Map<string, RuntimeFeatures>([
    ['codex', codexCatalogs(transport)],
    ['dsh', dshFeatures(transport)],
    ['grok', grokFeatures(transport)],
    ['pi', piFeatures(transport)],
  ])
  const cache = new Map<string, RuntimeFeatures>()
  return (id: string, caps?: RuntimeInfo['capabilities']) => {
    const actions = catalogPluginActions(id, caps)
    const key = JSON.stringify([id, ...actions])
    const existing = cache.get(key)
    if (existing) return existing
    const features = { ...genericCatalogFeatures(transport, id, actions), ...overrides.get(id) }
    cache.set(key, features)
    return features
  }
})

export function runtimeFeatures(id?: string, owner?: PaneOwner, caps?: RuntimeInfo['capabilities']) {
  return id ? featuresFor(owner)(id, caps) : undefined
}
