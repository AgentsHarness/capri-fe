// Generated from acp-hub/wire/session. Do not edit.
// From that directory run go run ./gen to update or go run ./gen -check to verify.

export const HostSessionPhaseValues = ["approval","question","running","compacting","failed","finished"] as const
export type HostSessionPhase = typeof HostSessionPhaseValues[number]

export const SubscriberRoleValues = ["admin","user","guest"] as const
export type SubscriberRole = typeof SubscriberRoleValues[number]

export const TodoStatusValues = ["todo","completed"] as const
export type TodoStatus = typeof TodoStatusValues[number]

export type FePrefsDoc = {
  liteReplay?: boolean
  autoTodoNewSession?: boolean
  workspaceFullPath?: boolean
  entryFadeIn?: boolean
  streamTextSmooth?: boolean
  uiMotion?: boolean
  thoughtLines?: number
  toolDensityRank?: number
  pageFlipOnSend?: boolean
  steerFollowUps?: boolean
  questionTimeoutEnabled?: boolean
  questionTimeoutSecs?: number
}

export type GuestSessionItem = {
  hostId: string
  hostName?: string
  sessionId: string
  cwd?: string
  title?: string
  addedAt?: number
  stale?: boolean
}

export type GuestTokenRecord = {
  id: string
  token: string
  label: string
  createdAt: number
  expiresAt: number
  revoked: boolean
  sessions: GuestSessionItem[]
  lastUsedAt?: number
}

export type HostInfo = {
  upgradeRequired?: boolean
  hostId: string
  hostName: string
  ownerId?: string
  online: boolean
  ready?: boolean
  busy?: boolean
  booting?: boolean
  pendingCount?: number
  local?: boolean
  version?: string
  lastSeenAgeMs?: number
  lastSeen?: string
  port?: number
}

export type HostSession = {
  action?: string
  sessionId: string
  runtimeId: string
  agent: string
  cwd: string
  title: string
  state: HostSessionPhase
  at: number
  pending?: number
}

export type HubPrefsDoc = {
  pinnedWorkspaces?: string[]
  pinnedSessions?: string[]
  todos?: Record<string, TodoStatus>
  fePrefs?: FePrefsDoc
  entries?: Record<string, PrefsEntry>
}

export type HubRelayBucket = {
  leMs: number
  count: number
}

export type HubRelayStats = {
  requests: number
  completed: number
  errors: number
  inflight: number
  avgMs: number
  maxMs: number
  percentileSamples?: number
  p50Ms: number
  p95Ms: number
  p99Ms: number
  buckets?: HubRelayBucket[]
  overflow?: number
}

export type HubStats = {
  relay?: HubRelayStats
}

export type PrefsEntry = {
  v: string
  at: number
  site: string
  d?: boolean
}

export type SubscriberRow = {
  id: number
  ip?: string
  userAgent?: string
  role: SubscriberRole
  userId?: string
  userLabel?: string
  guestId?: string
  guestLabel?: string
  hostId?: string
  sessionId?: string
  connectedAt: number
}
