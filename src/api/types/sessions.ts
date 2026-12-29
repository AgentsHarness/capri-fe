import type { CatalogSkill } from './session.catalogs.generated'
import type { ContextCategory, ContextDetail, Details } from './session.details.generated'
import type { ActivityProcess, Info, SessionPhase, Usage } from './session.payloads.generated'

export type { HostInfo, HostSession } from './session.hub.generated'

export type SessionInfo = {
  stallId?: string
  runtimeId?: string
  sessionId: string
  cwd?: string
  title?: string
  lastTurnSummary?: string
  updatedAt?: string
  meta?: unknown
  status?: {
    state: SessionPhase
    busy?: boolean
    awaitingInput?: boolean
    lastActiveAt?: number
  }
  hasTasks?: boolean
  bgCount?: number
  bgRunning?: number
  currentModelId?: string
  reasoningEffort?: string
}

export type WorkspaceSummary = {
  sessionId: string
  runtimeId?: string
  cwd: string
  title?: string
  lastTurnSummary?: string
  updatedAt?: string
  currentModelId?: string
  reasoningEffort?: string
  numMessages?: number
}

export type WorkspaceGroup = {
  cwd: string
  label: string
  sessions: WorkspaceSummary[]
}

export type TopTask = {
  taskId: string
  title: string
  command?: string
  isMonitor?: boolean
  outputFile?: string
}

export type DetachedTask = ActivityProcess & { outputFile?: string }

export type ScheduledTask = {
  taskId: string
  prompt: string
  interval: string
  nextFireAt?: string
}

export type {
  RewindPoint, RewindConflict, RewindResult as RewindExecuteResult, RewindMode, Stats as SessionStats,
} from './session.payloads.generated'

export type SessionInfoDetail = Info

export type ContextUsageCategory = ContextCategory

export type ContextInfoDetail = Omit<ContextDetail, 'used'> & {
  used: number
} & Required<Pick<ContextDetail,
  'systemPromptTokens' | 'toolDefinitionsCount' | 'toolDefinitionsTokens' |
  'messageCount' | 'messageTokens' | 'freeTokens' | 'usagePct' |
  'autoCompactThresholdPercent' | 'usageCategories'
>>

export type SessionInfoExt = Partial<Omit<Details, 'context'>> & {
  context?: ContextInfoDetail
}

export type { SessionSnapshot as SessionState, GuestSessionState } from './session.payloads.generated'

// Per-model native rows may omit counters. The UI normalizes the aggregate
// turn count separately from model totals.
export type SessionUsageModel = Partial<Omit<Usage, 'modelUsage' | 'turns' | 'cacheHitRate' | 'usageIsIncomplete' | 'reasoningOmitted'>>
export type SessionUsageData = SessionUsageModel & Pick<Usage, 'usageIsIncomplete' | 'reasoningOmitted'> & {
  modelUsage?: Record<string, SessionUsageModel>
  numTurns?: number
}

export type AgentSkill = Omit<CatalogSkill, 'source'>

export type FollowUp = {
  label: string
}
