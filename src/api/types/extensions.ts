import type { MemoryListing } from '../../lib/memory'
import type {
  CatalogAgent, CatalogInboxItem, CatalogSettingItem, CatalogSettingSection,
  CatalogSettingsPayload, CatalogWorkflow,
} from './session.catalogs.generated'

export type {
  CatalogDiffFile as SessionDiffFile,
  CatalogHook as ExtensionHook,
  CatalogPermissionRule as PermissionRule,
  CatalogPermissionsPayload as RuntimePermissionsData,
  CatalogPlugin as ExtensionPlugin,
  CatalogSavedPermission as SavedPermission,
} from './session.catalogs.generated'

export type {
  CustomModelFilters,
  ExtensionSkill,
  ModelOption,
  PersonaIO,
  PersonaRow,
  ReasoningEffortOption,
} from './session.extensions.generated'

// The catalog decoder supplies defaults for these optional wire fields.
export type AgentRow = CatalogAgent & Required<Pick<CatalogAgent,
  'description' | 'scope' | 'builtin' | 'isDefault' | 'model' | 'promptMode' |
  'tools' | 'toolsDeclared' | 'disallowedTools' | 'skills'
>>

export type MemoryToggleResult = {
  message: string
  enabled: boolean
  disabledReason?: string
  listing?: MemoryListing
}

/** The agent's answer to memory forget (`outcome` tagged enum). */
export type MemoryForgetResult =
  | { outcome: 'forgotten'; wasAlreadyForgotten: boolean }
  | { outcome: 'rejected'; reason: string; message: string }

export type InboxItem = CatalogInboxItem & { delivery: 'steer' | 'queue' }

export type RuntimeSettingItem = CatalogSettingItem & { value: string | number | boolean }
export type RuntimeSettingsSection = Omit<CatalogSettingSection, 'items'> & { items: RuntimeSettingItem[] }
export type RuntimeSettingsData = Omit<CatalogSettingsPayload, 'sections'> & { sections: RuntimeSettingsSection[] }

export type WorkflowInfo = CatalogWorkflow & Required<Pick<CatalogWorkflow, 'description' | 'source'>>

/**
 * One `[model.<id>]` entry from config.toml — the custom BYOK model schema.
 * All fields optional except the id (section key), `model` (routing slug) and `base_url`.
 */
export type CustomModelConfig = {
  /** Section key — `[model.<id>]`. Required; stable identifier. */
  id: string
  /** Routing slug sent in API requests. Required. */
  model?: string
  /** Endpoint base URL, e.g. "https://api.x.ai/v1". Required. */
  base_url?: string
  name?: string
  description?: string
  api_key?: string
  /** Env var name(s) for the provider key — string or array. */
  env_key?: string | string[]
  /** Name of a `[auth_provider.<name>]` credential helper. */
  auth_provider?: string
  model_provider?: string
  /** Base URL for API-key auth (session auth uses base_url). */
  api_base_url?: string
  max_completion_tokens?: number
  temperature?: number
  top_p?: number
  /** "chat_completions" (default), "responses", "messages". */
  api_backend?: 'chat_completions' | 'responses' | 'messages'
  context_window?: number
  /** Auto-compact threshold percent (0-100). */
  auto_compact_threshold_percent?: number
  system_prompt_label?: string
  use_concise?: boolean
  /** System-prompt identity, e.g. "grok-build". */
  agent_type?: string
  inference_idle_timeout_secs?: number
  max_retries?: number
  hidden?: boolean
  supported_in_api?: boolean
  /** none | minimal | low | medium | high | xhigh | max */
  reasoning_effort?: string
  supports_reasoning_effort?: boolean
  reasoning_efforts?: (
    | string
    | { value: string; id?: string; label?: string; description?: string; default?: boolean }
  )[]
  supports_backend_search?: boolean
  /** true/false dynamic, or fixed N. */
  compactions_remaining?: boolean | number
  compaction_at_tokens?: boolean | number
  show_model_fingerprint?: boolean
  stream_tool_calls?: boolean
  extra_headers?: Record<string, string>
  query_params?: Record<string, string>
  env_http_headers?: Record<string, string>
}
