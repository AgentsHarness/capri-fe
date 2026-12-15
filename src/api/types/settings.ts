import type { Tokens, UsageReport } from './session.payloads.generated'

/**
 * x.ai/billing config (xai-grok-shell extensions/billing.rs BillingConfig,
 * camelCase). Only the fields the credits chip consumes are typed; the
 * rest passes through the wire untouched.
 */
export type BillingConfig = {
  /** Included credit usage as a percentage of the allowance (0–100). */
  creditUsagePercent?: number
  /** Remaining prepaid balance in USD cents (positive = bought credits). */
  prepaidBalance?: { val: number }
  /** Deprecated: included monthly credit budget in cents. */
  monthlyLimit?: { val: number }
  /** Deprecated: credits used this period in cents. */
  used?: { val: number }
  currentPeriod?: { start?: string; end?: string }
  [k: string]: unknown
}

/** x.ai/billing top-level response (BillingConfigResponse). */
export type BillingConfigResponse = {
  config?: BillingConfig | null
  onDemandEnabled?: boolean
  subscriptionTier?: string
  [k: string]: unknown
}

// While aggregating, individual models can have only a subset of counters.
export type TokenUsageStat = Partial<Tokens>
export type UsageReportData = Partial<Omit<UsageReport, 'total' | 'byModel'>> & {
  total?: TokenUsageStat
  byModel?: Record<string, TokenUsageStat>
}
