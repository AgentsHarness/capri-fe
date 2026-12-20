const EFFORT_TOKENS = ['xhigh', 'minimal', 'medium', 'high', 'max', 'ultra', 'persistent', 'low', 'none', 'off'] as const

function normalizeToken(s: string): string {
  return s.trim().toLowerCase().replace(/[_\s-]/g, '')
}

/** Preserve the wire value, including case and punctuation. Older catalogs
 * can restore a display ID or a normalized spelling instead. Only use a
 * normalized match if it identifies exactly one option. */
export function resolveEffort<T extends { id?: string; value: string }>(
  options: readonly T[] | undefined,
  current: string | undefined,
): T | undefined {
  if (!options || !current?.trim()) return
  const exact = options.find(option => option.value === current) ?? options.find(option => option.id === current)
  if (exact) return exact
  const key = normalizeToken(current)
  const matches = options.filter(option => normalizeToken(option.value) === key ||
    (option.id && normalizeToken(option.id) === key))
  return matches.length === 1 ? matches[0] : undefined
}

/**
 * 过滤/规范化 effort 标签字符：value/id 本身已是标准档位词时直接采用
 * （防止上游错位 label 劫持显示）；否则在 label/value/id 里做子串匹配，
 * 命中即收敛为对应简写档位，避免 "Extra High Effort" 等长字符撑宽弹窗。
 */
export function formatEffortLabel(e: { id?: string; label?: string; value?: string }): string {
  for (const k of ['value', 'id'] as const) {
    const v = e[k]
    if (v && EFFORT_TOKENS.includes(normalizeToken(v) as (typeof EFFORT_TOKENS)[number])) {
      return normalizeToken(v)
    }
  }
  const target = `${e.label || ''} ${e.value || ''} ${e.id || ''}`.toLowerCase()
  if (
    target.includes('xhigh') ||
    target.includes('extra high') ||
    target.includes('extra-high')
  ) {
    return 'xhigh'
  }
  if (target.includes('minimal')) return 'minimal'
  if (target.includes('medium')) return 'medium'
  if (target.includes('high')) return 'high'
  if (target.includes('max')) return 'max'
  if (target.includes('low')) return 'low'
  return e.label || e.value || ''
}

const EFFORT_WEIGHTS: Record<string, number> = {
  off: 0,
  none: 0,
  minimal: 1,
  low: 2,
  medium: 3,
  high: 4,
  xhigh: 5,
  max: 6,
  ultra: 7,
  persistent: 8,
}

/** 语义强度权重（从小到大排序）。 */
export function effortWeight(e: { id?: string; label?: string; value?: string }): number {
  const norm = formatEffortLabel(e).toLowerCase()
  return EFFORT_WEIGHTS[norm] ?? 99
}
