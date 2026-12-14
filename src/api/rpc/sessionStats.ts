import type { SessionStats } from '../types/sessions'

export function parseSessionStats(s: unknown): SessionStats {
  if (!s || typeof s !== 'object' || Array.isArray(s)) {
    throw new Error('session stats: 响应缺少 stats')
  }
  const o = s as Record<string, unknown>
  const num = (v: unknown): number | undefined =>
    typeof v === 'number' && Number.isFinite(v) ? v : undefined
  const ctx = o.context as Record<string, unknown> | undefined
  const used = num(ctx?.used)
  const size = num(ctx?.size)
  const context = size != null && size >= 0 && (ctx?.used === null || (used != null && used >= 0))
    ? { used: used ?? null, size }
    : undefined
  return {
    ...(Number.isSafeInteger(o.usageSeq) && Number(o.usageSeq) >= 0 ? { usageSeq: Number(o.usageSeq) } : {}),
    ...(num(o.reasoningTokens) != null ? { reasoningTokens: num(o.reasoningTokens) } : {}),
    ...(o.usageIsIncomplete === true ? { usageIsIncomplete: true } : {}),
    ...(context ? { context } : {}),
    ...(o.costEstimated === true ? { costEstimated: true } : {}),
    ...(num(o.costUsd) != null ? { costUsd: num(o.costUsd) } : {}),
    ...(num(o.cacheCreationTokens) != null ? { cacheCreationTokens: num(o.cacheCreationTokens) } : {}),
    turns: num(o.turns) ?? 0,
    steps: num(o.steps) ?? 0,
    llmDurationMs: num(o.llmDurationMs) ?? 0,
    ...(num(o.toolDurationMs) != null ? { toolDurationMs: num(o.toolDurationMs) } : {}),
    ...(num(o.firstTokenAvgMs) != null ? { firstTokenAvgMs: num(o.firstTokenAvgMs) } : {}),
    ...(num(o.tokensPerSec) != null ? { tokensPerSec: num(o.tokensPerSec) } : {}),
    cacheHitRate: num(o.cacheHitRate) ?? 0,
    inputTokens: num(o.inputTokens) ?? 0,
    outputTokens: num(o.outputTokens) ?? 0,
    totalTokens: num(o.totalTokens) ?? (num(o.inputTokens) ?? 0) + (num(o.outputTokens) ?? 0),
    cachedReadTokens: num(o.cachedReadTokens) ?? 0,
    modelCalls: num(o.modelCalls) ?? 0,
  }
}
