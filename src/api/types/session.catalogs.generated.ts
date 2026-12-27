// Generated from acp-hub/wire/session. Do not edit.
// From that directory run go run ./gen to update or go run ./gen -check to verify.

export type CatalogAgent = {
  name: string
  description?: string
  scope?: string
  path?: string
  enabled: boolean
  builtin?: boolean
  isDefault?: boolean
  active?: boolean
  model?: string
  effort?: string
  promptMode?: string
  promptPreview?: string
  promptBody?: string
  promptTruncated?: boolean
  tools?: string[]
  toolsDeclared?: boolean
  disallowedTools?: string[]
  skills?: string[]
  isolation?: string
}

export type CatalogChangesPayload = {
  files: CatalogDiffFile[]
}

export type CatalogDiffFile = {
  path: string
  patch: string
  additions: number
  deletions: number
  status?: string
}

export type CatalogHook = {
  name: string
  event?: string
  handlerType?: string
  matcher?: string
  command?: string
  url?: string
  source?: string
  sourceDir?: string
  trustStatus?: string
  pluginId?: string
  timeoutMs?: number
  disabled?: boolean
  pinned?: boolean
  canToggle?: boolean
}

export type CatalogHooksPayload = {
  hooks: CatalogHook[]
  projectTrusted?: boolean
  loadErrors?: string[]
}

export type CatalogInboxItem = {
  id: string
  "type": string
  delivery: string
  text: string
  imageCount?: number
  promptId?: string
  createdAt?: number
}

export type CatalogMcpResource = {
  name: string
  description?: string
  uri?: string
  uriTemplate?: string
}

export type CatalogMcpServer = {
  name: string
  displayName?: string
  source?: string
  sourceLabel?: string
  enabled?: boolean
  status?: string
  authRequired?: boolean
  setupRequired?: boolean
  toolCount?: number
  tools?: CatalogMcpTool[]
  resources?: CatalogMcpResource[]
  resourceTemplates?: CatalogMcpResource[]
  resourceError?: string
  toolsError?: string
}

export type CatalogMcpTool = {
  name: string
  displayName?: string
  description?: string
  enabled?: boolean
  inputSchema?: Record<string, unknown>
}

export type CatalogPermissionRule = {
  action: string
  resource: string
  effect: string
}

export type CatalogPermissionsPayload = {
  sessionRules: CatalogPermissionRule[]
  saved: CatalogSavedPermission[]
}

export type CatalogPlugin = {
  id?: string
  name: string
  source?: string
  enabled?: boolean
  description?: string
  status?: string
  version?: string
  canToggle?: boolean
  updateTarget?: string
  outdated?: boolean
}

export type CatalogSavedPermission = {
  id: string
  action: string
  resource: string
  createdAt?: number
  updatedAt?: number
}

export type CatalogSettingItem = {
  key: string
  label: string
  value: unknown
}

export type CatalogSettingSection = {
  title: string
  items: CatalogSettingItem[]
}

export type CatalogSettingsPayload = {
  readonly: boolean
  source?: string
  sections: CatalogSettingSection[]
}

export type CatalogSkill = {
  id?: string
  name: string
  source?: string
  description?: string
  scope?: string
  qualifiedName?: string
  argHint?: string
  enabled?: boolean
  userInvocable?: boolean
  content?: string
  canToggle?: boolean
}

export type CatalogWorkflow = {
  name: string
  description?: string
  when_to_use?: string
  source?: string
  scope?: string
  path?: string
  runId?: string
  status?: string
  members?: CatalogWorkflowMember[]
}

export type CatalogWorkflowMember = {
  label: string
  phase?: string
  outcome?: string
}
