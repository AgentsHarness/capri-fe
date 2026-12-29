// Generated from acp-hub/wire/session. Do not edit.
// From that directory run go run ./gen to update or go run ./gen -check to verify.

export const ActivityStateValues = ["ok","unsupported","failed"] as const
export type ActivityState = typeof ActivityStateValues[number]

export const ArchiveActionValues = ["archive","restore","delete","deleteDirect"] as const
export type ArchiveAction = typeof ArchiveActionValues[number]

export const BranchActionValues = ["list","tree","clone","fork"] as const
export type BranchAction = typeof BranchActionValues[number]

export const GuestInputKindValues = ["permission","select","question","questions","input","editor","plan","folder_trust","diff_review","mcp_elicit","other"] as const
export type GuestInputKind = typeof GuestInputKindValues[number]

export const HistoryDetailValues = ["full","meta","lite"] as const
export type HistoryDetail = typeof HistoryDetailValues[number]

export const RewindActionValues = ["list","preview","execute"] as const
export type RewindAction = typeof RewindActionValues[number]

export const RewindModeValues = ["conversation_only","files_only","all"] as const
export type RewindMode = typeof RewindModeValues[number]

export const SessionPhaseValues = ["idle","active","awaiting"] as const
export type SessionPhase = typeof SessionPhaseValues[number]

export const TaskKillOutcomeValues = ["killed","already_exited","not_found"] as const
export type TaskKillOutcome = typeof TaskKillOutcomeValues[number]

export const TaskKillSourceValues = ["clientUi","teardown"] as const
export type TaskKillSource = typeof TaskKillSourceValues[number]

export type Activity = {
  sessionId: string
  runtimeId: string
  tasks: ActivitySource<ActivityTask>
  subagents: ActivitySource<ActivitySubagent>
  probe: ActivitySource<ActivityProcess>
  detached?: ActivityProcess[]
}

export type ActivityProcess = {
  taskId: string
  command?: string
  description?: string
  monitorDescription?: string
  pid?: number
}

export type ActivityRequest = Target & SubagentMessagePayload & {
  runtimeId?: string
  taskId?: string
  terminalId?: string
  subagentId?: string
  source?: TaskKillSource
  text?: string
}

export type ActivitySource<T> = {
  state: ActivityState
  at: number
  complete: boolean
  reason?: string
  items: T[]
}

export type ActivitySubagent = {
  subagentId: string
  canMessage?: boolean
  parentSessionId: string
  childSessionId?: string
  subagentType?: string
  description?: string
  taskPreview?: string
  startedAtEpochMs?: number
  durationMs?: number
  turnCount?: number
  toolCallCount?: number
  tokensUsed?: number
  contextWindowTokens?: number
  contextUsagePct?: number
  toolsUsed?: string[]
  errorCount?: number
}

export type ActivityTask = {
  taskId: string
  toolCallId?: string
  sessionId: string
  command?: string
  description?: string
  running: boolean
  failed?: boolean
}

export type AgentDisplay = {
  version?: string
  showResolvedModel?: boolean
}

export type AgentPresetOption = {
  id: string
  name?: string
  description?: string
  color?: string
  supportsPlan: boolean
  duringTurn?: boolean
}

export type ArchiveChange = Target & {
  runtimeId: string
  action: ArchiveAction
}

export type BranchMessage = {
  index?: number
  entryId: string
  text: string
}

export type BranchNode = BranchMessage & {
  role: string
  label?: string
  depth: number
  leaf: boolean
  forkable: boolean
}

export type BranchRequest = Target & {
  runtimeId?: string
  action: BranchAction
  entryId?: string
}

export type BranchResult = {
  sessionId?: string
  cwd?: string
  runtimeId?: string
  includesTurn?: boolean
  warning?: string
  canReopen?: boolean
  text?: string
  messages?: BranchMessage[]
  tree?: BranchNode[]
  leafId?: string
}

export type CancelRequest = {
  sessionId: string
  cancelTrigger?: string
  cancelSubagents?: boolean
  rewindIfNoOutput?: boolean
  rewindIfPristine?: boolean
}

export type CatalogModel = {
  modelId: string
  name: string
  available?: boolean
  supportsImages?: boolean
  description?: string
  agentType?: string
  contextWindows?: number[]
  contextWindowSelection?: number
  defaultEffort?: string
  effortOptions?: EffortOption[]
  contextWindow?: number
  supportsReasoning?: boolean
  supportsFast?: boolean
  reasoningEfforts?: string[]
}

export type ClientCaps = {
  fs: FSCaps
  terminal: boolean
}

export type ClientResponse = {
  sessionId: string
  receivedAt: number
  requestId: string
  interactionKind: string
  result?: Record<string, unknown>
  error?: string
}

export type Command = {
  name: string
  description?: string
  source?: string
  id?: string
  aliases?: string[]
  argHint?: string
  invocation?: string
  qualifiedName?: string
  scope?: string
  enabled?: boolean
}

export type CommandsRequest = Target & {
  runtimeId?: string
}

export type CompactRequest = {
  sessionId: string
  customInstructions?: string
}

export type ContentBlock = Record<string, unknown>

export type ContextCategory = {
  label: string
  tokens: number
  detail?: string
}

export type ContextDetail = {
  used: number | null
  total: number
  freeTokens?: number
  usagePct?: number
  turnCount: number
  toolCallCount: number
  messageCount?: number
  compactionCount?: number
  autoCompactThresholdPercent?: number
  usageCategories?: ContextCategory[]
}

export type ContextUsage = {
  used: number | null
  size: number
}

export type DSHTeamChange = {
  action: string
  taskId?: string
  expectedRevision?: number
  subject?: string
  description?: string
  blockedBy?: string[]
  writeScopes?: string[]
}

export type DSHTeamState = {
  enabled: boolean
  tasks: DSHTeamTask[]
}

export type DSHTeamTask = {
  id: string
  revision: number
  subject: string
  description: string
  status: string
  blockedBy: string[]
  ownerName?: string
  ready: boolean
  writeScopes?: string[]
  writeScopeWarnings?: string[]
}

export type Details = {
  sessionId: string
  runtimeId: string
  cwd: string
  model?: string
  reasoningEffort?: string
  apiBackend?: string
  conversationId?: string
  turns: number
  context?: ContextDetail
}

export type EffortOption = {
  id?: string
  value: string
  label?: string
  "default"?: boolean
}

export type Event = Record<string, unknown>

export type FSCaps = {
  readTextFile: boolean
  writeTextFile: boolean
}

export type GitLogEntry = {
  hash: string
  shortHash: string
  author: string
  email: string
  timestamp: number
  date: string
  message: string
  refs?: string
  parents: string[]
  body?: string
}

export type GuestPendingInput = {
  kind: GuestInputKind
  count: number
  receivedAt?: number
}

export type GuestRuntimeInfo = {
  name: string
  id: string
  available: boolean
  capabilityVersion: number
  capabilities: Record<string, boolean> | null
}

export type GuestSessionState = {
  sessionState: SessionPhase
  busy: boolean
  awaitingInput: boolean
  pendingInput?: GuestPendingInput
}

export type GuestStatus = GuestSessionState & {
  capabilityVersion: number
  hostId: string
  hostName: string
  homeDir?: string
  ready: boolean
  booting: boolean
  sessionId?: string
  cwd?: string
  runtimeId?: string
  runtimes?: GuestRuntimeInfo[]
  models?: unknown
  modes?: unknown
  configOptions?: unknown
  agentStartedAt?: number
  permissionMode?: string
}

export type HostHello = HostSnapshot & {
  "type": string
}

export type HostSnapshot = RuntimeCatalog & ReadySnapshot & {
  ready: boolean
  busy: boolean
  booting: boolean
  bootError?: string
  homeDir?: string
  pendingRequests?: PendingReq[]
  capabilities: ClientCaps
  roster?: SessionSnapshot[]
  agentStartedAt?: number
  permissionMode: string
}

export type Info = {
  runtimeId?: string
  sessionId: string
  title?: string
  cwd?: string
  updatedAt?: string
  state?: SessionPhase
  busy: boolean
  model?: ModelInfo
  contextUsed?: number
  contextSize?: number
  gitBranch?: string
  gitIsWorktree?: boolean
  gitMainRepo?: string
  hostId: string
  hostName: string
  homeDir?: string
}

export type InterjectRequest = QueueRequest & {
  text: string
}

export type ListSessionsOpts = {
  cwd?: string
  cursor?: string
  meta?: Record<string, unknown>
}

export type LoadRequest = Target & {
  meta?: Record<string, unknown>
}

export type ModeOption = {
  value: string
  name: string
  description?: string
  unrestricted?: boolean
  duringTurn?: boolean
}

export type ModePatch = {
  permission?: string
  plan?: boolean
  agentPreset?: string
}

export type ModelCatalog = {
  deferred?: boolean
  supportsImages?: boolean
  currentModelId: string
  reasoningEffort: string
  fast?: boolean
  availableModels: CatalogModel[]
}

export type ModelInfo = {
  modelId: string
  name?: string
  reasoningEffort?: string
  contextWindow?: number
}

export type ModelResult = {
  models?: ModelCatalog
  warning?: string
}

export type NativeSearchRequest = {
  runtimeId: string
  query?: string
  limit?: number
}

export type NativeSessionHit = {
  sessionId: string
  runtimeId: string
  cwd: string
  summary: string
  updatedAt: string
  snippet?: string
}

export type PendingReq = {
  interactionKind: string
  permissionMeta?: boolean
  deadlineAt?: number
  requestId: string
  method?: string
  params?: Record<string, unknown>
  sessionId: string
  receivedAt: number
}

export type PermissionResult = {
  outcome: string
  optionId?: string
  scope?: PermissionScope
  followupMessage?: string
}

export type PermissionScope = {
  kind?: string
  tool_name?: string
  server?: string
  commandParts?: string[]
  isGlob?: boolean
}

export type PromptOpts = {
  messageId?: string
  meta?: Record<string, unknown>
}

export type PromptRequest = PromptOpts & {
  sessionId: string
  blocks: ContentBlock[]
}

export type QueueRequest = Target & {
  runtimeId?: string
  id?: string
  newText?: string
  ids?: string[]
  expectedVersion?: number
}

export type ReadySnapshot = {
  hostId: string
  hostName: string
  sessionId?: string
  cwd?: string
  agentDisplay?: AgentDisplay
  modes?: unknown
  configOptions?: unknown
  models?: unknown
}

export type RecoverStallRequest = {
  sessionId: string
  stallId: string
}

export type RenameRequest = {
  sessionId: string
  title: string
}

export type ReportRequest = {
  sessionId?: string
  cwd?: string
  from?: number
  to?: number
}

export type RewindConflict = {
  path: string
  conflictType: string
}

export type RewindPoint = {
  entryId: string
  index: number
  timestamp?: unknown
  summary?: string
  hasFileChanges: boolean
}

export type RewindRequest = Target & {
  runtimeId: string
  action: RewindAction
  entryId?: string
  mode?: RewindMode
  previewId?: string
  confirmed?: boolean
  confirmConflicts?: boolean
}

export type RewindResult = {
  points?: RewindPoint[]
  previewId?: string
  mode?: RewindMode
  targetPromptIndex?: number
  promptText?: string
  cleanFiles?: string[]
  conflicts?: RewindConflict[]
  revertedFiles?: string[]
  warning?: string
}

export type RuntimeCatalog = {
  capabilityVersion: number
  workspace?: WorkspaceCapabilities
  runtimes?: RuntimeInfo[]
  defaultRuntimeId?: string
}

export type RuntimeInfo = {
  id: string
  name: string
  available: boolean
  capabilityVersion: number
  capabilities: Record<string, boolean> | null
  runningSessions: number
}

export type RuntimeModelsRequest = {
  runtimeId: string
  sessionId?: string
}

export type RuntimeModes = {
  deferred?: boolean
  permission: string
  options: ModeOption[]
  plan?: boolean
  agentPreset?: string
  agentPresets?: AgentPresetOption[]
}

export type RuntimeModesRequest = {
  runtimeId: string
  sessionId?: string
  cwd?: string
}

export type SessionBtw = {
  btwSessionId: string
  askedAt: number
  question: string
  answer?: string
  error?: string
  success: boolean
  model?: string
  afterMsgSeq: number
}

export type SessionConfig = {
  agentPreset?: string
  runtimeMode?: ModePatch
  runtimeId?: string
  runtimeContextWindow?: number
  runtimeModel?: string
  runtimeEffort?: string
  runtimeFast?: boolean
  cwd: string
  additionalDirectories: string[]
  mcpServers: Record<string, unknown>[]
  meta?: Record<string, unknown>
}

export type SessionSnapshot = SessionState & {
  state: SessionPhase
}

export type SessionState = {
  runtimeId?: string
  sessionId: string
  cwd?: string
  title?: string
  updatedAt?: string
  busy: boolean
  stallId?: string
  compacting?: boolean
  awaitingInput: boolean
  lastActiveAt?: number
  lastTurnAt?: number
  lastTurnFailed?: boolean
  lastPromptId?: string
  lastAction?: string
  createdAt?: number
  context?: ContextUsage
  currentModelId?: string
  reasoningEffort?: string
  runtimeMode?: ModePatch
}

export type SessionStateResponse = {
  ok: boolean
  session: SessionSnapshot
}

export type SessionUpdatesOpts = {
  offset?: number
  limit?: number
  stream?: boolean
  chunkSize?: number
  turnIndex?: number
  detail?: HistoryDetail
}

export type SetModelRequest = {
  fast?: boolean
  runtimeId?: string
  modelId: string
  reasoningEffort?: string
  contextWindow?: number
  sessionId: string
}

export type SetRuntimeModeRequest = ModePatch & {
  runtimeId: string
  sessionId: string
}

export type Stats = {
  usageSeq?: number
  reasoningTokens?: number
  usageIsIncomplete?: boolean
  turns: number
  steps: number
  llmDurationMs: number
  toolDurationMs?: number
  firstTokenAvgMs?: number
  tokensPerSec?: number
  cacheHitRate: number
  inputTokens: number
  outputTokens: number
  totalTokens: number
  cachedReadTokens: number
  modelCalls: number
  cacheCreationTokens?: number
  costUsd?: number
  costEstimated?: boolean
  context?: ContextUsage
}

export type Status = HostSnapshot & {
  mode?: string
  hubUrl?: string
  authMeta?: unknown
  sessionMeta?: unknown
}

export type SubagentMessagePayload = {
  agentAddress?: string
  queue?: boolean
  content?: unknown[]
}

export type Target = {
  sessionId: string
  cwd?: string
}

export type TaskKillResult = {
  taskId: string
  outcome: TaskKillOutcome
}

export type TaskLog = {
  taskId: string
  command?: string
  description?: string
  outputFile?: string
  output?: string
  completed?: boolean
  running?: boolean
  pid?: number
  failed?: boolean
  truncated?: boolean
}

export type Tokens = {
  inputTokens: number
  outputTokens: number
  totalTokens: number
  cachedReadTokens: number
  cacheCreationTokens: number
  reasoningTokens: number
  modelCalls: number
  turns: number
  cacheHitRate: number
}

export type UpdatesPage = {
  updates?: unknown[]
  totalCount: number
  hasMore: boolean
  promptStarts?: number[]
  promptPreviews?: string[]
  btw?: SessionBtw[]
}

export type UpdatesRequest = Target & SessionUpdatesOpts & {
  parentSessionId?: string
}

export type UpdatesResponse = UpdatesPage & {
  ok: boolean
  sessionId: string
  projected?: HistoryDetail
  omittedBytes?: number
  streamed?: boolean
  goal: Record<string, unknown> | null
}

export type Usage = Tokens & {
  costIsPartial?: boolean
  apiDurationMs?: number
  costUsdTicks?: number
  costEstimated?: boolean
  usageIsIncomplete?: boolean
  modelUsage?: Record<string, Usage>
}

export type UsageReport = {
  usageIsIncomplete?: boolean
  from?: number
  to?: number
  sessions: number
  total: Tokens
  byModel?: Record<string, Tokens>
  coverageFrom?: number
  coverageTo?: number
}

export type WorkspaceCapabilities = {
  version: number
  dirs: boolean
  mkdir: boolean
  pathSearch: boolean
  contentSearch: boolean
  filePreview?: boolean
  gitRead: boolean
  gitWrite: boolean
  gitSync: boolean
  worktree: boolean
  fileBrowse?: boolean
}

export type WorktreeResumeRequest = {
  sessionId: string
  runtimeId?: string
  sourceCwd: string
  copyMode?: string
  worktreeType?: string
  restoreCode?: boolean
  gitRef?: string
}
