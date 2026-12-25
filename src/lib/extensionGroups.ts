import type { ExtensionHook, ExtensionSkill } from '../api/types/extensions'

export function cmpStrCi(a: string, b: string): number {
  return a.toLowerCase().localeCompare(b.toLowerCase()) || a.localeCompare(b)
}

/** Unknown status remains visible under both filters. */
export function filterByStatus<T extends object>(items: T[], filter: StatusFilter): T[] {
  if (filter === 'all') return items
  return items.filter((x) => {
    const enabled = (x as { enabled?: boolean }).enabled
    return enabled === undefined || (filter === 'enabled') === enabled
  })
}

export type StatusFilter = 'all' | 'enabled' | 'disabled'

type ExtGroup<T> = { key: string; label: string; items: T[] }

/**
 * Group items by a string key (source / scope). Returns null when NO item
 * carries the key — callers fall back to a flat A-Z list (e.g. hooks, whose
 * web payload has no source field yet). Groups sort A-Z; unkeyed stragglers
 * collect under "Other" last. Items within a group sort A-Z by name.
 */
export function groupBySourceKey<T extends { name: string }>(
  items: T[],
  keyOf: (t: T) => string | undefined,
): ExtGroup<T>[] | null {
  const buckets = new Map<string, T[]>()
  for (const it of items) {
    const k = keyOf(it)
    const key = k && k !== '' ? k : 'Other'
    const arr = buckets.get(key)
    if (arr) arr.push(it)
    else buckets.set(key, [it])
  }
  if (buckets.size === 1 && buckets.has('Other')) return null
  return [...buckets.entries()]
    .map(([key, groupItems]) => ({
      key,
      label: key,
      items: [...groupItems].sort((a, b) => cmpStrCi(a.name, b.name)),
    }))
    .sort((a, b) => {
      if (a.key === 'Other') return 1
      if (b.key === 'Other') return -1
      return cmpStrCi(a.label, b.label)
    })
}

// ── hooks 行/分组（TUI extensions_modal.rs 对齐）───────────────────

/** TUI hook_row_label: `on:{event} /{matcher}`; 无 event（本地回退数据）
 *  时退回裸 name。 */
export function hookRowLabel(h: ExtensionHook): string {
  if (!h.event) return h.name
  return `on:${h.event}${h.matcher ? ` /${h.matcher}` : ''}`
}

/**
 * TUI hook_source_meta: 来源分组标签 + 排序 kind（Project < Global <
 * Claude < Plugin < Custom）。分组依据：hook 全名前缀（global/、
 * project/、plugin/、claude/）优先，sourceDir 兜底。
 */
function hookSourceMeta(h: ExtensionHook): { label: string; kind: number } {
  const name = h.name
  const dir = h.sourceDir ?? ''
  if (name.startsWith('project/')) return { label: 'Project hooks', kind: 0 }
  if (name.startsWith('global/')) return { label: 'Global hooks', kind: 1 }
  if (name.startsWith('claude/')) return { label: 'Claude settings', kind: 2 }
  const plugin = /\.grok\/(?:plugins|installed-plugins)\/([^/]+)/.exec(dir)
  if (name.startsWith('plugin/')) {
    return plugin?.[1] ? { label: `Plugin: ${plugin[1]}`, kind: 3 } : { label: 'Plugin', kind: 3 }
  }
  if (dir.includes('/.claude/')) return { label: 'Claude settings', kind: 2 }
  if (!dir) return { label: 'Other', kind: 4 }
  return { label: `Custom: ${dir.replace(/^\/Users\/[^/]+/, '~')}`, kind: 4 }
}

/**
 * TUI hooks modal 分组：组按 kind 排序（Project→Global→Claude→Plugin→
 * Custom），组内按行 label（on:event /matcher）A-Z。
 */
export function groupHooksForDisplay(hooks: ExtensionHook[]): {
  label: string
  kind: number
  items: ExtensionHook[]
}[] {
  const buckets = new Map<string, { label: string; kind: number; items: ExtensionHook[] }>()
  for (const h of hooks) {
    const meta = hookSourceMeta(h)
    const b = buckets.get(meta.label)
    if (b) b.items.push(h)
    else buckets.set(meta.label, { label: meta.label, kind: meta.kind, items: [h] })
  }
  return [...buckets.values()]
    .map((g) => ({
      ...g,
      items: [...g.items].sort((a, b) => cmpStrCi(hookRowLabel(a), hookRowLabel(b))),
    }))
    .sort((a, b) => (a.kind - b.kind) || cmpStrCi(a.label, b.label))
}

/** TUI 行内命令描述：`→ {command|url|(no command)}`。 */
export function hookCommandText(h: ExtensionHook): string {
  return `→ ${h.command ?? h.url ?? '(no command)'}`
}

/**
 * Skills scope order — TUI skill_group: Project → User → Plugin →
 * Bundled → Server → Config (missing levels are skipped).
 */
const SKILL_SCOPE_ORDER: ReadonlyArray<{ scope: string; label: string }> = [
  { scope: 'project', label: 'Project' },
  { scope: 'user', label: 'User' },
  { scope: 'plugin', label: 'Plugin' },
  { scope: 'bundled', label: 'Bundled' },
  { scope: 'server', label: 'Server' },
  { scope: 'config', label: 'Config' },
]

function skillScopeGroup(s: ExtensionSkill): { key: string; label: string } {
  const scope = (s.scope ?? '').toLowerCase()
  // TUI SkillScope::Local | Repo → Project.
  const normalized = scope === 'local' || scope === 'repo' ? 'project' : scope
  const found = SKILL_SCOPE_ORDER.find((g) => g.scope === normalized)
  if (found) return { key: found.scope, label: found.label }
  return { key: scope || 'unknown', label: s.scope || 'unknown' }
}

export function groupSkills<T extends ExtensionSkill>(skills: T[]): ExtGroup<T>[] {
  const buckets = new Map<string, { label: string; rank: number; items: T[] }>()
  for (const s of skills) {
    const { key, label } = skillScopeGroup(s)
    let b = buckets.get(key)
    if (!b) {
      const rank = SKILL_SCOPE_ORDER.findIndex((g) => g.scope === key)
      b = { label, rank, items: [] }
      buckets.set(key, b)
    }
    b.items.push(s)
  }
  return [...buckets.values()]
    .sort((a, b) => {
      const ra = a.rank === -1 ? SKILL_SCOPE_ORDER.length : a.rank
      const rb = b.rank === -1 ? SKILL_SCOPE_ORDER.length : b.rank
      return ra - rb || cmpStrCi(a.label, b.label)
    })
    .map((b) => ({
      key: b.label,
      label: b.label,
      items: [...b.items].sort((a, b) => cmpStrCi(a.name, b.name)),
    }))
}
