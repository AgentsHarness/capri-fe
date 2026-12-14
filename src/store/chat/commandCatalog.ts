import { extension, extensionScope } from './extensions'
import { transport } from '../../api/client'
import { publicCommands, type RuntimeCommand } from '../../api/rpc/runtimes'
import type { AcpEvent, AgentSkill, WorkflowInfo } from '../../api/types'
import type { ExtensionsPayload } from '../../api/transport'
import { canManageExtensions, commandAccess } from './commandAccess'
import { historyReplayActive } from './globals'
import { viewRuntime } from './runtimes'
import type { ChatState, SetState } from './types'

type Lists = {
  commands: RuntimeCommand[]
  workflows: WorkflowInfo[]
  plugins: ExtensionsPayload
  skills: { items: AgentSkill[]; local?: ExtensionsPayload; warning?: string }
  hooks: Awaited<ReturnType<typeof transport.hooksList>>
}
type Kind = keyof Lists
type Entry<T> = {
  key: string
  data?: T
  pending?: Promise<void>
  error?: string
  // A push may precede the first full read (which also includes disabled skills).
  live?: boolean
  loaded?: boolean
}
export type Catalogs = { [K in Kind]?: Entry<Lists[K]> }

export function catalogKey(s: ChatState, kind: Kind) {
  const access = commandAccess(s)
  if (kind === 'commands' ? access.discovery === 'none' : !canManageExtensions(s, kind)) return
  return JSON.stringify([extensionScope(s), kind, kind === 'hooks' ? s.hooksVersion : access.discovery])
}

export function catalog<K extends Kind>(s: ChatState, kind: K): Entry<Lists[K]> | undefined {
  const entry = s.catalogs?.[kind]
  return entry && entry.key === catalogKey(s, kind) ? entry : undefined
}

export function invalidateCatalogs(set: SetState, ...kinds: Kind[]) {
  set((s) => {
    const catalogs = { ...s.catalogs }
    for (const kind of kinds) delete catalogs[kind]
    return { catalogs }
  })
}

function message(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

type Dependency = <K extends 'plugins' | 'skills'>(kind: K) => Promise<Lists[K]>

async function legacyCommands(sessionId: string, dependency: Dependency, advertised?: RuntimeCommand[]) {
  const [list, skills] = await Promise.allSettled([
    advertised ?? transport.commandsList({ sessionId }).then((result) => {
      const rows = (result as { commands?: unknown })?.commands
      if (!Array.isArray(rows)) throw new Error('命令列表格式错误')
      return publicCommands(rows)
    }),
    dependency('skills'),
  ])
  if (list.status === 'rejected' && skills.status === 'rejected') throw skills.reason
  const commands = list.status === 'fulfilled' ? list.value : []
  const rows: AgentSkill[] = skills.status === 'fulfilled' ? skills.value.local?.skills ?? skills.value.items : []
  const supplemental = rows.filter((row) => row.userInvocable !== false && (row.enabled === false || list.status === 'rejected')).map((row) => ({
    ...row, source: 'skill', qualifiedName: row.qualifiedName ?? (row.scope ? `${row.scope}:${row.name}` : undefined),
  }))
  const projected = publicCommands(supplemental)
  return list.status === 'rejected' ? projected : withDisabled(commands, projected, 'read')
}

type Loader<K extends Kind> = (s: ChatState, sessionId: string, dependency: Dependency, advertised?: RuntimeCommand[]) => Promise<Lists[K]>
const loaders: { [K in Kind]: Loader<K> } = {
  commands: (s, id, dependency, advertised) => commandAccess(s).discovery === 'legacy'
    ? legacyCommands(id, dependency, advertised) : transport.runtimeCommands(id, viewRuntime(s), s.cwd),
  plugins: () => transport.extensions(),
  hooks: async (_, sessionId, dependency) => {
    try { return await transport.hooksList({ sessionId }) }
    catch { return { hooks: (await dependency('plugins')).hooks } }
  },
  skills: async (s, sessionId, dependency) => {
    try {
      return { items: await transport.skillsList({ sessionId, cwd: s.cwd }) }
    } catch (error) {
      return { items: [], local: await dependency('plugins'), warning: message(error) }
    }
  },
  workflows: async (_, sessionId) => {
    const { workflows } = await transport.workflowsList({ sessionId })
    if (!Array.isArray(workflows)) throw new Error('工作流列表格式错误')
    return workflows
  },
}

// The registry may already have a toggle that the session actor hasn't
// published yet. Once the read completes, a later push can re-enable it.
function withDisabled(active: RuntimeCommand[], full: RuntimeCommand[], latest: 'read' | 'push') {
  const disabled = full.filter((item) => item.source === 'skill' && item.enabled === false)
  const primary = latest === 'read' ? disabled : active
  const names = new Set<string>()
  for (const item of primary) {
    if (item.source !== 'skill') continue
    names.add(item.name.toLowerCase())
    if (item.qualifiedName) names.add(item.qualifiedName.toLowerCase())
  }
  const keep = (item: RuntimeCommand) => item.source !== 'skill' ||
    (!names.has(item.name.toLowerCase()) && !names.has(item.qualifiedName?.toLowerCase() ?? ''))
  return latest === 'read' ? [...active.filter(keep), ...disabled] : [...active, ...disabled.filter(keep)]
}

export function applyCommandUpdate(s: ChatState, set: SetState, ev: Extract<AcpEvent, { type: 'commands_update' }>) {
  const rows = ev.commands ?? ev.availableCommands
  if (historyReplayActive() || !ev.sessionId || ev.sessionId !== s.sessionId || !Array.isArray(rows)) return
  if ((ev.hostId && ev.hostId !== s.hostId) || (ev.runtimeId && ev.runtimeId !== viewRuntime(s)) || (ev.cwd && ev.cwd !== s.cwd)) return
  const key = catalogKey(s, 'commands')
  if (!key) return
  const current = catalog(s, 'commands')
  const active = publicCommands(rows)
  const extensions = extension(s, 'grok.skills')
  const data = extensions ? withDisabled(active, current?.data ?? [], 'push') : active
  const commands = { ...current, key, data, live: true, loaded: current?.loaded || !extensions, error: undefined }
  const catalogs = { ...s.catalogs, commands }
  // Changes to the active list replace it directly. Never pull commands in
  // response to a push, as even a skills/list read can produce one.
  for (const [kind, source] of [['skills', 'skill'], ['workflows', 'workflow']] as const) {
    const subset = (items: RuntimeCommand[]) => items.filter((c) => c.source === source && c.enabled !== false)
    if (catalogs[kind]?.loaded && JSON.stringify(subset(current?.data ?? [])) !== JSON.stringify(subset(data))) delete catalogs[kind]
  }
  set({ catalogs })
}

// The promise doubles as an identity token. Invalidating and re-reading in
// the same workspace cannot let an older response replace its successor.
export function readCatalog(get: () => ChatState, set: SetState, kind: Kind, refresh = false): Promise<void> {
  const s = get()
  const key = catalogKey(s, kind)
  if (!key || (kind !== 'plugins' && (!s.sessionId || s.historyLoading))) return Promise.resolve()
  const entry = catalog(s, kind)
  if (entry?.pending) return entry.pending
  if (!refresh && entry?.loaded) return Promise.resolve()
  async function dependency<K extends 'skills' | 'plugins'>(target: K): Promise<Lists[K]> {
    if (catalogKey(get(), kind) !== key) throw new Error('会话已切换')
    await readCatalog(get, set, target)
    const result = catalog(get(), target)
    if (!result?.data) throw new Error(result?.error ?? '目录已失效')
    return result.data
  }
  const advertised = !refresh && entry?.live ? catalog(s, 'commands')?.data : undefined
  const pending: Promise<void> = loaders[kind](s, s.sessionId ?? '', dependency, advertised).then((result) => {
    const current = catalog(get(), kind)
    if (current?.pending !== pending) return
    let data = result
    if (kind === 'commands' && current.live) {
      const latest = catalog(get(), 'commands')?.data ?? []
      data = extension(get(), 'grok.skills') ? withDisabled(latest, result as RuntimeCommand[], 'read') : latest
    }
    set((state) => ({ catalogs: { ...state.catalogs, [kind]: { key, data, loaded: true } } }))
  }).catch((error) => {
    const current = catalog(get(), kind)
    if (current?.pending !== pending) return
    set((state) => ({ catalogs: { ...state.catalogs, [kind]: { ...current, pending: undefined, error: message(error) } } }))
  })
  const next = { key, pending, ...(advertised ? { data: advertised, live: true } : {}) }
  set((state) => ({ catalogs: { ...state.catalogs, [kind]: next } }))
  return pending
}
