import { ModalHeader } from '../../ui/ModalHeader'
import { usePane } from '../../../hooks/usePane'
import { useCodexTheme } from '../../../store/theme'
import { currentFeature, extensionScope, feature } from '../../../store/chat/extensions'
import { useEffect, useRef, useState } from 'react'
import { Puzzle } from 'lucide-react'
import type { ExtensionsPayload } from '../../../api/transport'
import type { ExtensionHook, ExtensionPlugin, ExtensionSkill } from '../../../api/types/extensions'
import { PluginItem } from './PluginItem'
import { SkillItem } from './SkillItem'
import { WorkflowsTab } from './WorkflowsTab'
import type { AgentSkill } from '../../../api/types'
import { canManageExtensions, commandAccess } from '../../../store/chat/commandAccess'
import { catalog, invalidateCatalogs, readCatalog } from '../../../store/chat/commandCatalog'
import type { ExtensionsTab } from '../../../store/chat/typesPublic'
import { Glyphs } from '../../../theme/glyphs'
import { IconGlyph } from '../../ui/IconGlyph'
import { Spinner } from '../../ui/Spinner'

const TAB_NAMES = { hooks: '钩子', plugins: '插件', skills: '技能', workflows: '工作流' }
const FILTER_NAMES = { all: '全部', enabled: '已启用', disabled: '已禁用' }

const TABS = [
  { id: 'hooks', label: 'hooks' },
  { id: 'plugins', label: 'plugins' },
  { id: 'skills', label: 'skills' },
  { id: 'workflows', label: 'workflows' },
] as const

function cmpStrCi(a: string, b: string): number {
  return a.toLowerCase().localeCompare(b.toLowerCase()) || a.localeCompare(b)
}

/** Status filter — TUI StatusFilter: All → Enabled → Disabled. */
type StatusFilter = 'all' | 'enabled' | 'disabled'
const STATUS_FILTERS: ReadonlyArray<{ id: StatusFilter; label: string }> = [
  { id: 'all', label: 'All' },
  { id: 'enabled', label: 'Enabled' },
  { id: 'disabled', label: 'Disabled' },
]

/** Unknown status remains visible under both filters. */
function filterByStatus<T extends object>(items: T[], filter: StatusFilter): T[] {
  if (filter === 'all') return items
  return items.filter((x) => {
    const enabled = (x as { enabled?: boolean }).enabled
    return enabled === undefined || (filter === 'enabled') === enabled
  })
}

type ExtGroup<T> = { key: string; label: string; items: T[] }

/**
 * Group items by a string key (source / scope). Returns null when NO item
 * carries the key — callers fall back to a flat A-Z list (e.g. hooks, whose
 * web payload has no source field yet). Groups sort A-Z; unkeyed stragglers
 * collect under "Other" last. Items within a group sort A-Z by name.
 */
function groupBySourceKey<T extends { name: string }>(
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
function hookRowLabel(h: ExtensionHook): string {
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
function groupHooksForDisplay(hooks: ExtensionHook[]): {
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
function hookCommandText(h: ExtensionHook): string {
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

function groupSkills<T extends ExtensionSkill>(skills: T[]): ExtGroup<T>[] {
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

/** Collapsible group header (click to fold the group's rows). */
function GroupHeader({
  label,
  count,
  collapsed,
  onToggle,
}: {
  label: string
  count: number
  collapsed: boolean
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      onClick={onToggle}
      className="sticky top-0 z-10 flex w-full cursor-pointer items-center gap-1.5 border-b border-gn-prompt-border/50 bg-gn-bg-base px-3 py-1 text-left hover:bg-gn-bg-highlight"
      title={collapsed ? `展开${label}` : `收起${label}`}
    >
      <span className="shrink-0 text-gn-gutter" aria-hidden>
        <IconGlyph glyph={collapsed ? Glyphs.chevron : Glyphs.chevronDown} />
      </span>
      <span className="min-w-0 flex-1 truncate text-[10.5px] font-medium uppercase tracking-wide text-gn-fg2">
        {label}
      </span>
      <span className="shrink-0 text-[10px] tabular-nums text-gn-gutter">{count}</span>
    </button>
  )
}

export function ExtensionsModal() {
  const { useChatStore, useUiStore } = usePane()
  const tab = useUiStore((s) => s.overlay?.kind === 'extensions' ? s.overlay.tab : undefined)
  const available = useChatStore((s) => tab && canManageExtensions(s, tab))
  const scope = useChatStore(extensionScope)
  if (!available || !tab) return null
  return <ExtensionPanel key={scope} tab={tab} scope={scope} />
}

function ExtensionPanel({ tab, scope }: { tab: ExtensionsTab; scope: string }) {
  const { surface, useChatStore, useUiStore } = usePane()
  const codex = useCodexTheme()
  const close = useUiStore((s) => s.closeOverlay)
  const panelRef = useRef<HTMLDivElement>(null)
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [hookToggleError, setHookToggleError] = useState<string>()
  const [reloadError, setReloadError] = useState<string>()
  const [hookBusyName, setHookBusyName] = useState<string>()
  const [skillBusyName, setSkillBusyName] = useState<string>()
  const [agentSkillError, setAgentSkillError] = useState<string>()
  const [pluginBusyName, setPluginBusyName] = useState<string>()
  const [pluginError, setPluginError] = useState<string>()
  const entry = useChatStore((s) => catalog(s, tab))
  const tabs = useChatStore(s => TABS.filter(t => canManageExtensions(s, t.id)).map(t => t.id).join(','))
  const writable = useChatStore(s => !!feature(s, 'manageHooks'))
  const managePlugins = useChatStore(s => feature(s, 'managePlugins'))
  const canCheckPlugins = !!managePlugins?.checkUpdates
  const hooksMeta = useChatStore((s) => catalog(s, 'hooks')?.data)
  const skills = useChatStore((s) => catalog(s, 'skills')?.data)
  const workflows = useChatStore((s) => catalog(s, 'workflows')?.data)
  const plugins = useChatStore((s) => catalog(s, 'plugins')?.data)
  const data = tab === 'hooks' ? { hooks: hooksMeta?.hooks ?? [], skills: [], plugins: [] }
    : plugins
  const loading = !entry || !!entry.pending
  const error = entry?.error
  const missing = !entry
  const previousTab = useRef<ExtensionsTab | undefined>(undefined)
  const { getState: get, setState: set } = useChatStore
  const current = currentFeature(get, tab, scope)
  const refresh = () => {
    if (!current()) return
    if (tab === 'plugins') {
      invalidateCatalogs(set, 'commands', 'skills', 'hooks', 'workflows')
      setPluginError(undefined)
    }
    if (tab === 'skills') invalidateCatalogs(set, 'commands')
    if (tab === 'hooks' || tab === 'skills') {
      setHookToggleError(undefined)
      setAgentSkillError(undefined)
      setReloadError(undefined)
    }
    void readCatalog(get, set, tab, true)
  }
  useEffect(() => {
    if (missing || previousTab.current !== tab) {
      const liveRuns = tab === 'workflows' && feature(get(), tab)?.key === 'dsh.workflows'
      void readCatalog(get, set, tab, liveRuns)
    }
    previousTab.current = tab
  }, [get, set, tab, missing])

  const toggleAgentSkill = async (skill: AgentSkill) => {
    const authorized = currentFeature(get, 'manageSkills', scope)
    const skills = authorized()
    if (!skills || (skills.idle && !commandAccess(get()).idle) || !catalog(get(), 'skills')?.data?.includes(skill)) return
    const { sessionId, cwd } = get()
    if (!current() || !sessionId || skillBusyName) return
    setSkillBusyName(skill.id ?? skill.name)
    setAgentSkillError(undefined)
    const enabled = skill.enabled === false
    let failure: string | undefined
    try {
      await skills.toggle({ name: skill.name, enabled, sessionId, cwd, ...(skill.id && { id: skill.id }) })
    } catch (e) {
      failure = e instanceof Error ? e.message : String(e)
    }
    if (!authorized()) return
    // Some providers scope toggles by name, others by exact registration.
    invalidateCatalogs(set, 'commands', 'skills')
    await readCatalog(get, set, 'skills')
    if (!authorized()) return
    const rows = catalog(get(), 'skills')?.data?.filter((row) => skill.id ? row.id === skill.id : row.name === skill.name)
    if (failure && !(rows?.length && rows.every((row) => row.enabled === enabled))) {
      setAgentSkillError(`${skill.name}: ${failure}`)
    } else set({ statusText: `已${enabled ? '启用' : '禁用'} skill ${skill.name}` })
    setSkillBusyName(undefined)
  }

  const togglePlugin = async (plugin: ExtensionPlugin) => {
    const authorized = currentFeature(get, 'managePlugins', scope)
    const plugins = authorized()
    if (!plugins?.toggle || plugin.canToggle === false || (plugins.idle && !commandAccess(get()).idle) || !catalog(get(), 'plugins')?.data?.plugins.includes(plugin)) return
    const { sessionId, cwd } = get()
    if (!current() || pluginBusyName || plugin.enabled === undefined) return
    setPluginBusyName(plugin.id ?? plugin.name)
    setPluginError(undefined)
    const enabled = plugin.enabled === false
    let failure: string | undefined
    try {
      await plugins.toggle({ sessionId: sessionId ?? '', cwd, name: plugin.name, enabled, ...(plugin.id && { id: plugin.id }) })
    } catch (e) {
      failure = e instanceof Error ? e.message : String(e)
    }
    if (!authorized()) return
    invalidateCatalogs(set, 'plugins', 'commands', 'skills', 'hooks', 'workflows')
    await readCatalog(get, set, 'plugins')
    if (!authorized()) return
    const row = catalog(get(), 'plugins')?.data?.plugins.find((item) => plugin.id ? item.id === plugin.id : item.name === plugin.name)
    if (failure && row?.enabled !== enabled) {
      setPluginError(`${plugin.name}: ${failure}`)
    } else set({ statusText: `已${enabled ? '启用' : '禁用'}插件 ${plugin.name}` })
    setPluginBusyName(undefined)
  }

  const checkPlugins = async () => {
    const authorized = currentFeature(get, 'managePlugins', scope)
    const plugins = authorized()
    if (!plugins?.checkUpdates || pluginBusyName || loading) return
    const { sessionId, cwd } = get()
    setPluginBusyName('__check__')
    setPluginError(undefined)
    try {
      const checked = await plugins.checkUpdates({ sessionId: sessionId ?? '', cwd })
      if (!authorized()) return
      set(state => {
        const entry = state.catalogs?.plugins
        if (!entry) return {}
        return { catalogs: { ...state.catalogs, plugins: { ...entry, data: checked, loaded: true } } }
      })
      const count = checked.plugins.filter(p => p.outdated).length
      set({ statusText: count > 0 ? `发现 ${count} 个可更新插件` : '所有插件均为最新' })
    } catch (e) {
      if (authorized()) setPluginError(e instanceof Error ? e.message : String(e))
    } finally {
      if (authorized()) setPluginBusyName(undefined)
    }
  }

  const updatePlugin = async (plugin: ExtensionPlugin) => {
    const authorized = currentFeature(get, 'managePlugins', scope)
    const plugins = authorized()
    if (!plugins?.update || !plugin.updateTarget || pluginBusyName) return
    const { sessionId, cwd } = get()
    setPluginBusyName(plugin.name)
    setPluginError(undefined)
    try {
      await plugins.update({ sessionId: sessionId ?? '', cwd, targets: [plugin.updateTarget] })
      if (!authorized()) return
      invalidateCatalogs(set, 'plugins', 'commands', 'skills', 'hooks', 'workflows')
      await readCatalog(get, set, 'plugins')
      if (authorized()) set({ statusText: `已更新插件 ${plugin.name}` })
    } catch (e) {
      if (authorized()) setPluginError(`${plugin.name}: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      if (authorized()) setPluginBusyName(undefined)
    }
  }

  const reloadBusy = hookBusyName === 'reload'
  const changeHook = async (hook?: ExtensionHook) => {
    const authorized = currentFeature(get, 'manageHooks', scope)
    const hooks = authorized()
    if (!hooks) return
    const { sessionId, hooksVersion } = get()
    if (!current() || !sessionId || hookBusyName || hook?.pinned || !catalog(get(), 'hooks')?.loaded) return
    const off = hook?.disabled === true
    setHookBusyName(hook?.name ?? 'reload')
    setHookToggleError(undefined)
    setReloadError(undefined)
    let failure: string | undefined
    try {
      await hooks.change(sessionId, hook)
    } catch (e) {
      failure = e instanceof Error ? e.message : String(e)
    }
    if (!authorized()) return
    if (get().hooksVersion === hooksVersion) invalidateCatalogs(set, 'hooks')
    await readCatalog(get, set, 'hooks')
    if (!authorized()) return
    const row = catalog(get(), 'hooks')?.data?.hooks.find((item) => item.name === hook?.name)
    const confirmed = hook ? row?.disabled === !off : get().hooksVersion !== hooksVersion
    if (failure && !confirmed) {
      if (hook) setHookToggleError(`${off ? '启用' : '停用'}失败（${hook.name}）: ${failure}`)
      else setReloadError(failure)
    } else set({ statusText: hook ? `${off ? '已启用' : '已停用'} hook ${hook.name}` : 'Hooks reloaded.' })
    setHookBusyName(undefined)
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!surface.ownsKeys(e)) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        close()
      }
    }
    window.addEventListener('keydown', onKey, true)
    panelRef.current?.focus()
    return () => window.removeEventListener('keydown', onKey, true)
  }, [surface, close])


  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center gn-modal-dim p-4"
      role="dialog"
      aria-modal="true"
      aria-label="extensions"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className="mt-8 w-full max-w-[560px] gn-modal-panel"
      >
        <ModalHeader icon={Puzzle} title={codex ? '扩展' : 'extensions'} onClose={() => close()}
          refresh={{ loading, disabled: !!hookBusyName || !!skillBusyName || !!pluginBusyName, onClick: refresh }} />

        {/* Tab bar — 窄屏可横向滚动，避免 tab 溢出弹窗 */}
        <div role="group" className="gn-extension-tabs gn-no-scrollbar flex gap-1 overflow-x-auto border-b border-gn-prompt-border px-2 pt-2">
          {TABS.filter(t => tabs.split(',').includes(t.id)).map((t) => (
            <button
              key={t.id}
              type="button"
              aria-pressed={tab === t.id}
              onClick={() => {
                useUiStore.getState().openOverlay({ kind: 'extensions', tab: t.id })
                setHookToggleError(undefined)
                setPluginError(undefined)
              }}
              className={`shrink-0 whitespace-nowrap rounded px-3 py-1.5 text-[12px] ${
 tab === t.id
                  ? 'bg-gn-bg-highlight text-gn-fg'
                  : 'text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg'
              }`}
            >
              {codex ? TAB_NAMES[t.id] : t.label}
            </button>
          ))}
        </div>

        {/* Status filter — TUI StatusFilter (All / Enabled / Disabled).
            Workflows 始终显示全部条目。
            hooks tab 专属：重载按钮右对齐（ml-auto）与过滤条同行。 */}
        {tab !== 'workflows' && (
          <div className="gn-filters flex items-center gap-1 border-b border-gn-prompt-border/50 px-3 py-1.5">
            {STATUS_FILTERS.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => setStatusFilter(f.id)}
                className={`rounded px-2 py-0.5 text-[10.5px] ${ statusFilter === f.id ? 'bg-gn-bg-highlight text-gn-fg' : 'text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg' }`}
                aria-pressed={statusFilter === f.id}
              >
                {codex ? FILTER_NAMES[f.id] : f.label}
              </button>
            ))}
            {tab === 'plugins' && canCheckPlugins ? (
              <button
                type="button"
                onClick={() => void checkPlugins()}
                disabled={!!pluginBusyName || loading || !!error}
                className="ml-auto inline-flex shrink-0 items-center gap-1 rounded px-2 py-0.5 text-[11px] text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg disabled:cursor-not-allowed disabled:opacity-50"
              >
                {pluginBusyName === '__check__' ? <Spinner size={10} /> : null}
                检查更新
              </button>
            ) : null}
            {tab === 'hooks' && writable ? (
              <span className="ml-auto flex min-w-0 items-center gap-2">
                {reloadError ? (
                  <span className="min-w-0 truncate text-[11px] text-gn-error">{reloadError}</span>
                ) : null}
                <button
                  type="button"
                  onClick={() => void changeHook()}
                  disabled={!writable || !!hookBusyName || loading || !!error}
                  className="inline-flex shrink-0 items-center gap-1 rounded px-2 py-0.5 text-[11px] text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg disabled:cursor-not-allowed disabled:opacity-50"
                  title="重新加载当前 Agent 的钩子配置"
                >
                  {reloadBusy ? <Spinner size={10} /> : null}
                  {reloadBusy ? '重载中…' : codex ? '重载钩子' : '重载 hooks（热加载）'}
                </button>
              </span>
            ) : null}
          </div>
        )}

        <div className="gn-extension-list max-h-[52cqh] overflow-y-auto overscroll-contain">
          {tab === 'workflows' ? (
            <WorkflowsTab loading={loading} error={error} workflows={workflows} onRetry={refresh} />
          ) : loading ? (
            <div className="px-4 py-6 text-center text-[12px] text-gn-muted">
              加载扩展…
            </div>
          ) : error ? (
            <div className="px-4 py-5 text-center">
              <div className="text-[12px] text-gn-red">{error}</div>
              <button
                type="button"
                onClick={refresh}
                className="mt-2 rounded px-3 py-1 text-[11px] text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg"
              >
                重试
              </button>
            </div>
          ) : tab === 'hooks' ? (
            <HooksTab
              data={data}
              hooksMeta={hooksMeta}
              filter={statusFilter}
              hint={hookToggleError}
              busyName={hookBusyName}
              onToggle={changeHook}
            />
          ) : tab === 'plugins' ? (
            <PluginsTab
              data={data}
              filter={statusFilter}
              error={pluginError}
              busyName={pluginBusyName}
              onToggle={(p) => void togglePlugin(p)}
              onUpdate={(p) => void updatePlugin(p)}
            />
          ) : (
            <SkillsTab
              filter={statusFilter}
              agentSkills={skills ?? []}
              agentSkillError={agentSkillError}
              skillBusyName={skillBusyName}
              onToggleSkill={(s) => void toggleAgentSkill(s)}
            />
          )}
        </div>
      </div>
    </div>
  )
}

// ── tabs ───────────────────────────────────────────────────────────────

/** A hook row, possibly with a source / source_dir (web payload lacks it today). */

function HookItem({
  h,
  busy,
  onToggle,
}: {
  h: ExtensionHook
  busy?: boolean
  onToggle: (h: ExtensionHook) => void
}) {
  const { useChatStore } = usePane()
  const manageHooks = useChatStore(s => !!feature(s, 'manageHooks'))
  const badge =
    h.pinned === true ? '[policy]' : h.disabled === true ? '[disabled]' : null
  const isOff = h.disabled === true
  return (
    <div
      className={`flex items-start gap-2.5 border-b border-gn-prompt-border/50 px-4 py-2 ${
 h.disabled ? 'opacity-50' : ''
      }`}
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className="truncate font-mono text-[12.5px] text-gn-fg">{hookRowLabel(h)}</span>
          {badge ? (
            <span className="shrink-0 rounded border border-gn-prompt-border px-1 text-[9px] leading-[14px] text-gn-muted">
              {badge}
            </span>
          ) : null}
        </div>
        <div className="mt-0.5 truncate font-mono text-[11px] text-gn-muted" title={h.command ?? h.url}>
          {h.command || h.url ? hookCommandText(h) : h.handlerType}
        </div>
        {h.trustStatus ? (
          <div className="mt-0.5 break-words text-[11px] text-gn-gutter">
            {[h.source, h.pluginId, h.handlerType, h.trustStatus].filter(Boolean).join(' · ')}
          </div>
        ) : h.event && h.name !== hookRowLabel(h) ? (
          <div className="mt-0.5 truncate text-[11px] text-gn-gutter" title={h.name}>
            {h.name}
          </div>
        ) : null}
      </div>
      {manageHooks && h.canToggle !== false && <button
        type="button"
        onClick={() => onToggle(h)}
        disabled={!manageHooks || busy || h.pinned === true}
        className="shrink-0 rounded px-2 py-0.5 text-[11px] text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg disabled:opacity-50"
        title={h.pinned === true ? '托管策略强制，不可停用' : isOff ? '启用钩子' : '停用钩子'}
      >
        {busy ? <Spinner size={10} /> : null}
        {isOff ? '启用' : '停用'}
      </button>}
    </div>
  )
}

function HooksTab({
  data,
  hooksMeta,
  filter,
  hint,
  busyName,
  onToggle,
}: {
  data?: ExtensionsPayload
  hooksMeta?: { projectTrusted?: boolean; loadErrors?: string[] }
  filter: StatusFilter
  hint?: string
  busyName?: string
  onToggle: (h: ExtensionHook) => void
}) {
  const all = (data?.hooks ?? [])
  // StatusFilter 按 enabled 语义过滤（TUI：enabled = !disabled）；状态
  // 未知的条目在任何过滤下都可见。
  const known = all.map((h) => ({
    ...h,
    enabled: h.disabled === undefined ? undefined : !h.disabled,
  }))
  const filtered = filterByStatus(known, filter)
  // TUI：按来源分组（Project/Global/Claude/Plugin/Custom），组内按行
  // label（on:event /matcher）A-Z。
  const groups = groupHooksForDisplay(filtered)
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  const toggle = (key: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  return (
    <>
      {hint ? (
        <div className="mx-4 mt-2 rounded border border-gn-prompt-border bg-gn-bg-dark px-2 py-1.5 text-[11px] text-gn-warning">
          {hint}
        </div>
      ) : null}
      {hooksMeta?.loadErrors?.length ? (
        <div className="mx-4 mt-2 rounded border border-gn-warning/60 bg-gn-bg-dark px-2 py-1.5 text-[11px] text-gn-warning">
          {hooksMeta.loadErrors.map((e, i) => (
            <div key={i}>{e}</div>
          ))}
        </div>
      ) : null}
      {filtered.length === 0 ? (
        <div className="px-4 py-6 text-center text-[12px] text-gn-muted">
          {all.length === 0 ? '未加载 hooks' : '没有匹配当前过滤的 hooks'}
        </div>
      ) : groups.length ? (
        groups.map((g) => (
          <div key={g.label}>
            <GroupHeader
              label={g.label}
              count={g.items.length}
              collapsed={collapsed.has(g.label)}
              onToggle={() => toggle(g.label)}
            />
            {!collapsed.has(g.label) &&
              g.items.map((h, index) => (
                <HookItem
                  key={h.name + index}
                  h={h}
                  busy={busyName === h.name}
                  onToggle={onToggle}
                />
              ))}
          </div>
        ))
      ) : null}
    </>
  )
}

function PluginsTab({
  data,
  filter,
  error,
  busyName,
  onToggle,
  onUpdate,
}: {
  data?: ExtensionsPayload
  filter: StatusFilter
  error?: string
  busyName?: string
  onToggle: (p: ExtensionPlugin) => void
  onUpdate?: (p: ExtensionPlugin) => void
}) {
  const all = data?.plugins ?? []
  // Group by source (TUI plugin origin groups); within group A-Z.
  const filtered = filterByStatus(all, filter)
  const groups = groupBySourceKey(filtered, (p) => p.source)
  const flat = [...filtered].sort((a, b) => cmpStrCi(a.name, b.name))
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  const toggle = (key: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  return (
    <>
      {error && (
        <div className="mx-4 mt-2 rounded border border-gn-diff-del-bg px-2 py-1.5 text-[11px] text-gn-red">
          {error}
        </div>
      )}
      {filtered.length === 0 ? (
        <div className="px-4 py-6 text-center text-[12px] text-gn-muted">
          {all.length === 0 ? '未安装插件' : '没有匹配当前过滤的插件'}
        </div>
      ) : groups ? (
        groups.map((g) => (
          <div key={g.key}>
            <GroupHeader
              label={g.label}
              count={g.items.length}
              collapsed={collapsed.has(g.key)}
              onToggle={() => toggle(g.key)}
            />
            {!collapsed.has(g.key) &&
              g.items.map((p) => (
                <PluginItem key={p.name} p={p} busy={busyName} onToggle={onToggle} onUpdate={onUpdate} />
              ))}
          </div>
        ))
      ) : (
        flat.map((p) => <PluginItem key={p.name} p={p} busy={busyName} onToggle={onToggle} onUpdate={onUpdate} />)
      )}
    </>
  )
}

function SkillsTab({
  filter,
  agentSkills,
  agentSkillError,
  skillBusyName,
  onToggleSkill,
}: {
  filter: StatusFilter
  agentSkills: AgentSkill[]
  agentSkillError?: string
  skillBusyName?: string
  onToggleSkill: (s: AgentSkill) => void
}) {
  // Scope order Project → User → Plugin → Bundled → Server → Config
  // (TUI skill_group); missing levels are skipped.
  const filtered = filterByStatus(agentSkills, filter)
  const groups = groupSkills(filtered)
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  const toggle = (key: string) =>
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  return (
    <>
      {agentSkillError && (
        <div className="mx-4 mt-2 rounded border border-gn-diff-del-bg px-2 py-1.5 text-[11px] text-gn-red">
          {agentSkillError}
        </div>
      )}
      {filtered.length === 0 ? (
        <div className="px-4 py-6 text-center text-[12px] text-gn-muted">
          {agentSkills.length === 0 ? '未安装 skills' : '没有匹配当前过滤的 skills'}
        </div>
      ) : (
        groups.map((g) => (
          <div key={g.key}>
            <GroupHeader
              label={g.label}
              count={g.items.length}
              collapsed={collapsed.has(g.key)}
              onToggle={() => toggle(g.key)}
            />
            {!collapsed.has(g.key) &&
              g.items.map((s) => (
                <SkillItem
                  key={s.id ?? s.qualifiedName ?? `${s.scope}:${s.name}`}
                  s={s}
                  busy={skillBusyName}
                  onToggle={onToggleSkill}
                />
              ))}
          </div>
        ))
      )}
    </>
  )
}
