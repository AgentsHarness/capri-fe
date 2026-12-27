// Generated from acp-hub/wire/session. Do not edit.
// From that directory run go run ./gen to update or go run ./gen -check to verify.

export const MagpieModeValues = ["open","read","refresh"] as const
export type MagpieMode = typeof MagpieModeValues[number]

export const MagpiePeriodValues = ["today","7d","30d"] as const
export type MagpiePeriod = typeof MagpiePeriodValues[number]

export type MagpieBreakdown = MagpieTotals & {
  provider?: string
  model?: string
  name?: string
  label?: string
}

export type MagpieQuota = {
  provider: string
  name?: string
  alias?: string
  plan?: string
  balance?: string
  windows?: MagpieWindow[]
  usage?: MagpieTotals
  readAt?: string
  stale?: boolean
  until?: string
  unavailable?: boolean
}

export type MagpieSnapshot = {
  hostId: string
  refreshing?: boolean
  quotas: MagpieQuota[]
  usage?: MagpieUsage
  quotaError?: string
  usageError?: string
}

export type MagpieTotals = {
  calls: number
  errors: number
  input: number
  output: number
  cache_read: number
  cache_write: number
  reasoning: number
  cost?: number
  unpriced: number
  credits?: number
}

export type MagpieUsage = MagpieTotals & {
  period: MagpiePeriod
  since?: string
  sessionCount?: number
  retried?: number
  canceled?: number
  providers?: MagpieBreakdown[]
  models?: MagpieBreakdown[]
  agents?: MagpieBreakdown[]
  series?: MagpieBreakdown[]
}

export type MagpieWindow = {
  name: string
  used?: number
  remaining?: number
  amount?: number
  limit?: number
  unit?: string
  display?: string
  resetsAt?: string
}
