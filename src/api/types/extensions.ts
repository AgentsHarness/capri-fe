import type { MemoryListing } from '../../lib/memory'

export type AgentRow = {
  name: string
  active?: boolean
  description: string
  scope: string
  path?: string
  enabled: boolean
  builtin: boolean
  isDefault: boolean
  /** "inherit" or a model id. */
  model: string
  /** "extend" or "full". */
  promptMode: string
  /** Authored allowlist. Empty with toolsDeclared false means the default toolset. */
  tools: string[]
  toolsDeclared: boolean
  disallowedTools: string[]
  skills: string[]
  effort?: string
  isolation?: string
  /** First 120 characters of the prompt body. */
  promptPreview?: string
  promptBody?: string
  promptTruncated?: boolean
}

export type PersonaIO = {
  name: string
  type: string
  required: boolean
  description?: string
}

export type PersonaRow = {
  name: string
  description?: string
  instructions?: string
  instructionsFile?: string
  scope: string
  path?: string
  deletable: boolean
  model?: string
  reasoningEffort?: string
  defaultIsolation?: string
  inputs: PersonaIO[]
  outputs: PersonaIO[]
  hasInputs: boolean
  hasOutputs: boolean
  instructionsTruncated?: boolean
}

export type MemoryToggleResult = {
  message: string
  enabled: boolean
  disabledReason?: string
  listing?: MemoryListing
}

/** The agent's answer to x.ai/memory/forget (`outcome` tagged enum). */
export type MemoryForgetResult =
  | { outcome: 'forgotten'; wasAlreadyForgotten: boolean }
  | { outcome: 'rejected'; reason: string; message: string }

/** Grok hook registry entry. */
export type ExtensionHook = {
  name: string
  trustStatus?: string
  source?: string
  pluginId?: string
  /** TUI HookEvent wire name (e.g. "pre_tool_use"). */
  event?: string
  /** Handler type ("command" | "http") — TUI HookHandlerType. */
  handlerType?: string
  /** Raw matcher pattern from config; absent = matches all tools. */
  matcher?: string
  command?: string
  /** HTTP handler URL (command hooks use `command` instead). */
  url?: string
  timeoutMs?: number
  /** Definition file directory — the web modal's grouping key (TUI sourceDir). */
  sourceDir?: string
  /** Disabled via ~/.grok/disabled-hooks (TUI `[disabled]` badge). */
  disabled?: boolean
  /** Managed-policy enforced — disable refused (TUI `[policy]` badge). */
  pinned?: boolean
  canToggle?: boolean
}

/** Runtime plugin registry entry. */
export type ExtensionPlugin = {
  id?: string
  name: string
  description?: string
  status?: string
  version?: string
  source?: string
  enabled?: boolean
  canToggle?: boolean
  updateTarget?: string
  outdated?: boolean
}

export type InboxItem = {
  id: string
  type: string
  delivery: 'steer' | 'queue'
  text: string
  imageCount?: number
  promptId?: string
  createdAt?: number
}

export type RuntimeSettingItem = {
  key: string
  label: string
  value: string | number | boolean
}

export type RuntimeSettingsSection = {
  title: string
  items: RuntimeSettingItem[]
}

export type RuntimeSettingsData = {
  readonly: boolean
  source?: string
  sections: RuntimeSettingsSection[]
}

export type SessionDiffFile = {
  path: string
  patch: string
  additions: number
  deletions: number
  status?: string
}

export type PermissionRule = {
  action: string
  resource: string
  effect: string
}

export type SavedPermission = {
  id: string
  action: string
  resource: string
  createdAt?: number
  updatedAt?: number
}

export type RuntimePermissionsData = {
  sessionRules: PermissionRule[]
  saved: SavedPermission[]
}

/** Grok skill registry entry (path = SKILL.md location). */
export type ExtensionSkill = {
  name: string
  scope?: string
  path?: string
  /** Optional enable state — skills without it stay visible under any filter. */
  enabled?: boolean
}

/**
 * POST /api/extensions/grok/workflows/list (x.ai/workflows/list) — one workflow catalog
 * entry. Mirrors the shell's `WorkflowListing`
 * (xai-grok-shell/src/session/workflow/registry.rs) and the pager's
 * `WorkflowInfo` (extensions_modal.rs): name / description always present;
 * when_to_use and path are skipped on the wire when absent.
 */
export type WorkflowInfo = {
  name: string
  runId?: string
  members?: { label: string; phase?: string; outcome?: string }[]
  description: string
  when_to_use?: string
  source: string
  path?: string
}

/**
 * One `[model.<id>]` entry from config.toml — the custom BYOK model schema
 * (mirrors the TUI's `ConfigModelOverride` in
 * xai-grok-shell/src/agent/config.rs). All fields optional except the id
 * (section key), `model` (routing slug) and `base_url`.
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

/**
 * POST /api/extensions/grok/models/filters — config.toml `[models]` 下的两个目录过滤名单。
 * `hidden` 对应 `hidden_models`：命中的条目从模型列表/选择器消失，但仍能用
 * `-m` 指定；`disabled` 对应 `disabled_models`：命中的条目从目录里整条移除。
 * 条目按「目录键名或模型 id」做 glob 匹配，所以既可写 id（grok-4.6），也可写
 * 模式（grok-*）——内置默认模型与官方拉取的模型不在 config.toml 里，只有这两
 * 份名单能挡掉它们。
 */
export type CustomModelFilters = {
  hidden: string[]
  disabled: string[]
}

/** One entry of models.availableModels. */
export type ModelOption = {
  modelId: string
  supportsFast?: boolean
  fast?: boolean
  available?: boolean
  supportsImages?: boolean
  name?: string
  description?: string
  agentType?: string
  /** Request endpoint when several rows share the same name and model id. */
  baseUrl?: string
  /** Current/default effort on this model (from meta). */
  reasoningEffort?: string
  /** Whether the model advertises supportsReasoningEffort. */
  supportsReasoningEffort?: boolean
  /** Selectable effort levels (empty when unsupported). */
  reasoningEfforts?: ReasoningEffortOption[]
  /** Model context window tokens (meta.totalContextTokens) — TUI context bar total. */
  contextWindow?: number
  /**
   * Context windows this model lets the client pick (meta.contextWindows).
   * The agent sends the key only when there is more than one choice, so an
   * absent list means "no menu" — never invent options locally: the agent
   * rejects a window the model does not declare (session/set_model answers
   * invalid_params, failing the whole switch).
   */
  contextWindows?: number[]
  /**
   * The session's explicit window choice for this model
   * (meta.contextWindow). Unset means the model default (`contextWindow`).
   */
  contextWindowSelection?: number
}

/** One effort row from model `_meta.reasoningEfforts` (or built-in fallback). */
export type ReasoningEffortOption = {
  /** Menu id (may remap, e.g. "deep" → wire "xhigh"). */
  id: string
  /** Display label (falls back to id/value). */
  label: string
  /** Canonical wire value sent as `_meta.reasoningEffort`. */
  value: string
  default?: boolean
}
