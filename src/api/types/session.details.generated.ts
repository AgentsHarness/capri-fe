// Generated from acp-hub/wire/session. Do not edit.
// From that directory run go run ./gen to update or go run ./gen -check to verify.

export type ContextCategory = {
  label: string
  tokens: number
  detail?: string
}

export type ContextDetail = {
  usagePending?: boolean
  aggregateOnly?: boolean
  used: number | null
  total: number
  systemPromptTokens?: number
  toolDefinitionsCount?: number
  toolDefinitionsTokens?: number
  freeTokens?: number
  usagePct?: number
  turnCount: number
  toolCallCount: number
  messageCount?: number
  messageTokens?: number
  compactionCount?: number
  autoCompactThresholdPercent?: number
  usageCategories?: ContextCategory[]
}

export type Details = {
  sessionId: string
  runtimeId: string
  cwd: string
  model?: string
  modelDisplayName?: string
  resolvedModelId?: string
  modelFingerprint?: string
  showModelFingerprint?: boolean
  reasoningEffort?: string
  apiBackend?: string
  conversationId?: string
  agentName?: string
  turns: number
  turnIndex?: number
  context?: ContextDetail
}
