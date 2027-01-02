// Generated from acp-hub/wire/session. Do not edit.
// From that directory run go run ./gen to update or go run ./gen -check to verify.

export const EventErrorSourceValues = ["agent","transport"] as const
export type EventErrorSource = typeof EventErrorSourceValues[number]

export const EventRecoveryActionValues = ["restart-agent"] as const
export type EventRecoveryAction = typeof EventRecoveryActionValues[number]

export const ImageRoleValues = ["user","assistant"] as const
export type ImageRole = typeof ImageRoleValues[number]

export const TaskLifecycleKindValues = ["started","completed"] as const
export type TaskLifecycleKind = typeof TaskLifecycleKindValues[number]

export const TrimmedActivityValues = ["thinking","thought_end","replying","tool","tool_end","none"] as const
export type TrimmedActivity = typeof TrimmedActivityValues[number]

export const TrimmedToolKindValues = ["tool","waiting","subagent"] as const
export type TrimmedToolKind = typeof TrimmedToolKindValues[number]

export type BackgroundTasksEventPayload = {
  tasks?: unknown[]
  truncated?: boolean
  sessionId?: string
  update?: Record<string, unknown>
}

export type BusyEventPayload = {
  sessionId?: string
}

export type CancelledEventPayload = {
  promptId?: string
  cancelTrigger?: string
  sessionId?: string
}

export type ChunkEventPayload = {
  hideFromScrollback?: boolean
  displayText?: string
  displayAsCron?: boolean
  elapsedMs?: number
  text: string
  messageId?: string
  ts?: number
  turnStartMs?: number
  streamStartMs?: number
  agentTimestampMs?: number
  msgSeq?: number
  eventId?: string
  sessionId?: string
}

export type ClientRequestResolvedEventPayload = {
  timedOut?: boolean
  interactionKind?: string
  msgSeq?: number
  hostId?: string
  receivedAt?: number
  requestId: string
  sessionId?: string
  method?: string
  cancelled?: boolean
  error?: string
  outcome?: string
  result?: Record<string, unknown>
}

export type ConfigOptionsUpdateEventPayload = {
  configOptions?: unknown
  sessionId?: string
  msgSeq?: number
}

export type DoneEventPayload = {
  promptId?: string
  promptText?: string
  stopReason?: string
  meta?: unknown
  sessionId?: string
}

export type ErrorEventPayload = {
  promptId?: string
  code?: string
  meta?: unknown
  runtimeId?: string
  message: string
  sessionId?: string
  source?: EventErrorSource
  action?: EventRecoveryAction
}

export type ExtNotificationEventPayload = {
  method?: string
  params?: Record<string, unknown>
  sessionId?: string
}

export type GenRateEventPayload = {
  sessionId?: string
  rate?: number
  active?: boolean
}

export type GitHeadChangedParams = {
  sessionId?: string
  branch?: string
  isWorktree?: boolean
  mainRepo?: string
  filesChanged?: boolean
  cwd?: string
}

export type ImageEventPayload = {
  sessionId?: string
  data: string
  mimeType?: string
  ts?: number
  agentTimestampMs?: number
  msgSeq?: number
  eventId?: string
  role?: ImageRole
}

export type LiveGapEventPayload = {
  hostId?: string
  fromSeq: number
  toSeq: number
}

export type LogEventPayload = {
  text: string
  sessionId?: string
}

export type McpElicitCompleteEventPayload = {
  sessionId?: string
  elicitationId: string
  serverName?: string
}

export type McpInitProgressEventPayload = {
  params?: McpInitProgressParams
}

export type McpInitProgressParams = {
  total?: number
  connected?: number
  sessionId?: string
}

export type McpServerStatusEventPayload = {
  params?: McpServerStatusParams
}

export type McpServerStatusParams = {
  sessionId?: string
  name?: string
  source?: string
  status?: string
  reason?: string
  detail?: string
}

export type ModelEventPayload = {
  sessionId?: string
  modelId?: string
  modelName?: string
  reasoningEffort?: string
}

export type ModesUpdateEventPayload = {
  modes?: unknown
  sessionId?: string
  msgSeq?: number
}

export type ParamsEventPayload = {
  sessionId?: string
  params?: Record<string, unknown>
}

export type PlanEventPayload = {
  entries: unknown
  sessionId?: string
  agentTimestampMs?: number
  msgSeq?: number
}

export type ResyncEventPayload = {
  fromSeq: number
}

export type RuntimeParamsEventPayload = {
  runtimeId?: string
  sessionId?: string
  params?: Record<string, unknown>
}

export type ScheduledTaskCreatedEventPayload = {
  sessionId?: string
  task?: Record<string, unknown>
  params?: Record<string, unknown>
  rawParams?: Record<string, unknown>
  rawTask?: Record<string, unknown>
  meta?: Record<string, unknown>
}

export type ScheduledTaskDeletedEventPayload = {
  sessionId?: string
  taskId?: string
  reason?: string
  params?: Record<string, unknown>
  rawParams?: Record<string, unknown>
  meta?: Record<string, unknown>
}

export type SessionInfoEventPayload = {
  msgSeq?: number
  title?: string
  updatedAt?: unknown
  sessionId?: string
  titleIsManual?: boolean
}

export type SessionLoadFinishedEventPayload = {
  sessionId?: string
  cwd?: string
  ok?: boolean
}

export type SessionLoadStartedEventPayload = {
  sessionId?: string
  cwd?: string
}

export type SessionNotificationEventPayload = {
  msgSeq?: number
  method?: string
  params?: Record<string, unknown>
  sessionId?: string
}

export type SessionRewoundEventPayload = {
  sessionId?: string
  targetPromptIndex?: number
  params?: SessionRewoundParams
}

export type SessionRewoundParams = {
  targetPromptIndex?: number
}

export type StatusEventPayload = {
  text: string
  notice?: boolean
  retrying?: boolean
  sessionId?: string
  action?: EventRecoveryAction
}

export type SubscribersChangedEventPayload = {
  count?: number
}

export type TaskLifecycleEventPayload = {
  kind: TaskLifecycleKind
  msgSeq?: number
  taskId?: string
  toolCallId?: string
  title: string
  command?: string
  isMonitor?: boolean
  failed?: boolean
  output?: string
  sessionId?: string
}

export type ThoughtEventPayload = {
  meta?: unknown
  text: string
  thoughtId?: string
  thoughtStartMs?: number
  thoughtEndMs?: number
  turnStartMs?: number
  streamStartMs?: number
  agentTimestampMs?: number
  msgSeq?: number
  msgSeqEnd?: number
  liteOmitted?: number
  eventId?: string
  sessionId?: string
}

export type ToolCallEventPayload = {
  toolCall: Record<string, unknown> | null
  sessionId?: string
  agentTimestampMs?: number
  msgSeq?: number
}

export type ToolCallUpdateEventPayload = {
  toolCallUpdate: Record<string, unknown> | null
  sessionId?: string
  agentTimestampMs?: number
  msgSeq?: number
}

export type TrimmedEventPayload = {
  sessionId?: string
  seq?: number
  activity?: TrimmedActivity
  activityId?: string
  toolKind?: TrimmedToolKind
}

export type TurnCompletedEventPayload = {
  promptId?: string
  promptText?: string
  sessionId?: string
  predictionTurnId?: string
  msgSeq?: number
  update?: Record<string, unknown>
  meta?: unknown
  stopReason?: string
  agentResult?: string
  elapsedMs?: number
  turnStartedAt?: number
  endMs?: number
}

export type UpdateEventPayload = {
  update?: Record<string, unknown>
  sessionId?: string
}

export type UsageEventPayload = {
  modelId?: string
  seq?: number
  usageSeq?: number
  runtimeId?: string
  sessionId?: string
  msgSeq?: number
  used?: number
  size?: number
  cost?: unknown
  usage?: Record<string, unknown>
}

export type UserChunkEventPayload = {
  promptId?: string
  elapsedMs?: number
  meta?: UserChunkMeta
  text: string
  isShell?: boolean
  hideFromScrollback?: boolean
  displayText?: string
  displayAsCron?: boolean
  turnStartMs?: number
  agentTimestampMs?: number
  msgSeq?: number
  eventId?: string
  streamStartMs?: number
  sessionId?: string
}

export type UserChunkMeta = {
  promptId?: string
}

export type UserMessageEventPayload = {
  text: string
  ts?: number
  isCron?: boolean
  isInterjection?: boolean
  isShell?: boolean
  msgSeq?: number
  sessionId?: string
  promptId?: string
}

export type YoloModeChangedEventPayload = {
  runtimeId?: string
  sessionId?: string
  params?: YoloModeChangedParams
}

export type YoloModeChangedParams = {
  yoloMode?: boolean
  autoMode?: boolean
  permissionMode?: string
  yolo_mode?: boolean
  auto_mode?: boolean
  permission_mode?: string
}
