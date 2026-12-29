import { paneService } from '../paneScope'
import { currentExtension, feature } from './extensions'
import { currentRuntime, viewRuntime } from './runtimes'
import { confirmedRuntimeMode } from './modeSnapshot'
import type { RuntimeModes } from '../../api/types/session.payloads.generated'
import {
  loadJSON,
  loadStr,
  removeKey,
  saveJSON,
  saveStr,
} from '../../lib/storage'
import type { ToolCallDensity } from '../../api/transport'
import {
  densityCollapsesCommands,
  densityCollapsesEdits,
  settingsFor,
} from '../settings'
import { toolDefaultDisplay } from '../../scrollback/toolDefault'
import { isBashModeTool } from './tools'
import type { ChatState, ModeFlags, SetState } from './types'
import { KEY } from '../../lib/keys'
import {
  normalizePermissionMode,
  permissionOf,
  type PermissionMode,
} from './modeView'

/** Global permission-mode flags (single object, all sessions share it). */
export const MODE_FLAGS_KEY = KEY.modeFlags
/** Per-session plan-mode copies (replay/current_mode_update is the authority). */
export const PLAN_FLAGS_KEY = KEY.planModes

/**
 * Normalize mode flags for persistence: only a confirmed non-ask write
 * (permissionMode auto / always-approve) or an explicit ask write
 * (`confirmedAsk`) is a record. Hello-ask echos land as ask — those are
 * the agent's default, not a client write, and must not shadow
 * config.toml on maybeReseed.
 */
export function normalizeModeFlags(flags: ModeFlags): ModeFlags {
  const permission = permissionOf(flags)
  if (permission !== 'ask') return { permissionMode: permission }
  return flags.confirmedAsk === true ? { confirmedAsk: true } : {}
}

// ── exit_plan_mode approval grace window ────────────────────────────
// After the FE approves/abandons a plan it clears planMode locally (the
// agent does not reliably re-broadcast afterwards). SSE events and the
// approval HTTP round-trip travel on separate channels, so a 'plan'
// broadcast queued BEFORE the approval can still land AFTER the local
// clear and wrongly resurrect the flag. For a short window after the
// approval, plan-ON signals are ignored — the approval response is
// causally later than any in-flight pre-exit event. After the window a
// 'plan' signal applies normally (the agent genuinely re-entered plan).
export const PLAN_EXIT_GRACE_MS = 1500

// ── client-global default permission mode (config.toml [ui]) ──
// Used to SEED the agent (session/new `_meta` / maybeReseed setMode).
// The composer badge does NOT read this — it only shows agent-confirmed
// state (hello / yolo_mode_changed / a setMode that already succeeded).
// Parse contract = TUI `permission_mode_from_ui_if_set`: any of the three
// keys present is an explicit setting; precedence permission_mode >
// approval_mode > yolo; unknown / "default" / yolo=false → Ask.

const UI_PERMISSION_MODE_KEYS = ['permission_mode', 'approval_mode', 'yolo'] as const

export const ASK_FLAGS: ModeFlags = { permissionMode: 'ask' }
/** 兼容常量：always-approve 的规范形态，不再含 yolo/auto 布尔。 */
export const YOLO_FLAGS: ModeFlags = { permissionMode: 'always-approve' }
/** 兼容常量：auto 的规范形态，不再含 yolo/auto 布尔。 */
export const AUTO_FLAGS: ModeFlags = { permissionMode: 'auto' }

function uiHas(ui: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(ui, key)
}

/** Map a settings `ui` section to permission flags ({} = no key set). */
export function permissionFlagsFromUi(ui?: Record<string, unknown>): ModeFlags {
  if (!ui) return {}
  if (!UI_PERMISSION_MODE_KEYS.some((k) => uiHas(ui, k))) return {}

  if (typeof ui.permission_mode === 'string') {
    const mode = normalizePermissionMode(ui.permission_mode)
    if (mode === 'always-approve') return { ...YOLO_FLAGS }
    if (mode === 'auto') return { ...AUTO_FLAGS }
    return { ...ASK_FLAGS }
  }

  if (typeof ui.approval_mode === 'string') {
    // TUI legacy: "always-approve" is AlwaysApprove; everything else Ask.
    return normalizePermissionMode(ui.approval_mode) === 'always-approve'
      ? { ...YOLO_FLAGS }
      : { ...ASK_FLAGS }
  }

  if (ui.yolo === true) return { ...YOLO_FLAGS }
  // Key present (including yolo = false) → explicit Ask, so a remote /
  // last-known always-approve cannot win.
  return { ...ASK_FLAGS }
}

export type PermissionModeLabel = PermissionMode

/** Canonical label for flags — same function the settings row and `_meta` share. */
export function permissionLabelFromFlags(flags: ModeFlags): PermissionModeLabel {
  return permissionOf(flags)
}

/** Effective default the next seed will use (no key → agent Ask). */
export function effectivePermissionLabelFromUi(
  ui?: Record<string, unknown>,
): PermissionModeLabel {
  return permissionLabelFromFlags(permissionFlagsFromUi(ui))
}

/**
 * hello 快照的权威权限模式（host 记录，canonical ask/auto/always-approve）
 * → store flags。无条件映射：ask 也显式给出（清掉 stale 的权限值），
 * 因为 host 的记录就是 agent 的真实状态——agent 内存态、经 host 每次
 * 变更与回显更新、随 agent 重启复位为 ask。缺字段
 * 返回 {} 不干预。
 */
export function permissionModeFromSnapshot(mode: unknown): ModeFlags {
  if (typeof mode !== 'string') return {}
  return { permissionMode: normalizePermissionMode(mode) }
}

function hasModeSignal(flags: ModeFlags): boolean {
  return flags.permissionMode !== undefined
}

/**
 * Seed source for maybeReseed: last-known *write* to this client, else
 * the config.toml default. Not used to paint the badge.
 *
 * An ask-only record is NOT a write — that is the hello-ask echo (agent
 * default). Treating it as last-known used to shadow a config.toml
 * `always-approve` / `auto` and skip reseed, so the composer badge never
 * appeared.
 */
export function sessionModeFlags(
  saved: ModeFlags,
  defaults: ModeFlags,
): ModeFlags {
  const savedFlags = normalizeModeFlags(saved)
  if (savedFlags.permissionMode !== undefined) return savedFlags
  if (savedFlags.confirmedAsk === true) return { ...ASK_FLAGS }
  return normalizeModeFlags(defaults)
}

/**
 * Live badge flags. Only agent-confirmed state:
 * - hello / yolo_mode_changed non-ask is authority
 * - hello ask: keep a write already accepted by THIS agent instance
 *   (`confirmedWrite` + saved non-ask); otherwise apply ask
 * Never paints config.toml. A failed / in-flight seed stays ask.
 */
export function resolveDisplayModeFlags(
  saved: ModeFlags,
  snap: ModeFlags,
  opts?: { confirmedWrite?: boolean },
): ModeFlags {
  const snapshot = permissionOf(snap)
  if (snapshot !== 'ask') return { permissionMode: snapshot }
  if (opts?.confirmedWrite) {
    const savedFlags = normalizeModeFlags(saved)
    if (savedFlags.permissionMode !== undefined) {
      return savedFlags
    }
  }
  // An explicit ask snapshot clears; an absent snapshot leaves the
  // current live permission untouched.
  return hasModeSignal(snap) ? { permissionMode: 'ask' } : {}
}

/**
 * 编辑行默认是否折叠（一行 +N/−M）。由通用设置里的工具调用密度决定：
 * detailed / diff focus 显示 diff，balanced 起收成一行。
 */
export function collapsedEditBlocks(): boolean {
  return densityCollapsesEdits()
}

/** shell 命令行默认是否收起（不展开输出预览）。 */
export function collapsedCommandBlocks(): boolean {
  return densityCollapsesCommands()
}

/** 工具行的窄类型（重排按 kind === 'tool' 过滤后使用）。 */
type ToolRow = Extract<ChatState['entries'][number], { kind: 'tool' }>

/**
 * 把仍停留在旧密度默认形态上的工具行重排到新档位。
 *
 * 只动「当前 expanded 正好等于旧默认」的行：用户显式展开/折起、且结果
 * 偏离旧默认的行保持手势结果；恰好落在旧默认上的行与 TUI 一样随档位翻。
 * detailed 的编辑/命令默认展开（truncated），探查类保持折叠；直连 bash
 * 恒展开，不参与。
 */
function remapToolDefaults(
  entries: ChatState['entries'],
  oldDensity: ToolCallDensity,
  newDensity: ToolCallDensity,
): { entries: ChatState['entries']; changed: boolean } {
  if (oldDensity === newDensity) return { entries, changed: false }
  let changed = false
  const next = entries.map((e) => {
    if (e.kind !== 'tool') return e
    const row: ToolRow = e
    if (isBashModeTool(row.raw ?? {})) return row
    const oldMode = toolDefaultDisplay(row.kindName, oldDensity)
    if (!!row.expanded !== (oldMode !== 'collapsed')) return row
    const newMode = toolDefaultDisplay(row.kindName, newDensity)
    if (newMode === oldMode) return row
    changed = true
    // displayMode 与 expanded 布尔同步镜像（toolDisplayMode 读侧优先
    // displayMode，只写布尔会把三态行洗错）。
    return {
      ...row,
      expanded: newMode !== 'collapsed',
      displayMode: newMode,
    }
  })
  return { entries: changed ? next : entries, changed }
}

/**
 * 密度切换后重排主 scrollback 与子代理视图里的工具行。分组范围随档位
 * 变化，因此切换时丢弃旧档位下的展开锚点。
 */
export function applyDensityDefaults(
  set: SetState,
  oldDensity: ToolCallDensity,
  newDensity: ToolCallDensity,
): void {
  if (oldDensity === newDensity) return
  set((s) => {
    const main = remapToolDefaults(s.entries, oldDensity, newDensity)
    let views = s.subagentViews
    let viewsChanged = false
    for (const [sid, view] of Object.entries(s.subagentViews)) {
      const r = remapToolDefaults(view.items, oldDensity, newDensity)
      if (!r.changed) continue
      if (!viewsChanged) {
        views = { ...s.subagentViews }
        viewsChanged = true
      }
      views[sid] = { ...view, items: r.entries }
    }
    return {
      ...(main.changed ? { entries: main.entries } : {}),
      ...(viewsChanged ? { subagentViews: views } : {}),
      expandedGroups: new Set(),
    }
  })
}

/**
 * Permission seeds for session/new|load `_meta` (TUI absent-key ≠ off:
 * only send when a flag is actually known). yolo wins over auto — the
 * two are mutually exclusive on the wire. A false-only record (= ask,
 * the agent's own default) is NOT a seed: the restart re-seed used to
 * map it through setMode(seed.yoloMode ? 'always-approve' : 'auto'),
 * silently switching an always-approve-configured agent to auto.
 */
export function permissionSeedMeta(
  flags: ModeFlags,
): { yoloMode: boolean; autoMode: boolean } | undefined {
  const permission = permissionOf(flags)
  if (permission === 'always-approve') return { yoloMode: true, autoMode: false }
  if (permission === 'auto') return { yoloMode: false, autoMode: true }
  return undefined
}

// ── agent-restart follow ────────────────────────────────────────────
// The agent's permission mode lives in ITS process memory only — host
// restart resets the host mirror to ask (it does not read config.toml).
// maybeReseed pushes last-known / config.toml onto the agent; the
// composer badge updates only after setMode succeeds (or hello already
// reported non-ask). Painting before the write is a false always-approve.
export const LAST_AGENT_STARTED_KEY = KEY.lastAgentStartedAt
/** Agent stamp we already pushed a config/last-known seed for. Shared
 *  across reloads so a refresh does not fire another setMode (that RPC
 *  was serializing with Shift+Tab and making cycleMode feel lagged). */
export const RESEED_STAMP_KEY = KEY.permissionReseededFor

export const modesFor = paneService((pane) => {
  const { transport } = pane
  const { ensureUiSettings, uiSettingsLoaded } = settingsFor(pane)

  function modeStorageKey(key: string) {
    if (!pane.target) return key
    const hostId = transport.getHost() ?? transport.getLocalHostId()
    return key + '.pane.' + (hostId ?? '')
  }

  function loadGlobalModeFlags(): ModeFlags {
    const parsed = loadJSON<unknown>(modeStorageKey(MODE_FLAGS_KEY), {})
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    // 白名单提取：只认权限字段，其余一律忽略——旧格式（per-session
    // map）或未知结构读出来就是 {}，绝不把杂散 key 展开进 store。
    const o = parsed as Record<string, unknown>
    return normalizeModeFlags({
      permissionMode: typeof o.permissionMode === 'string' ? o.permissionMode : undefined,
      confirmedAsk: o.confirmedAsk === true,
    })
  }

  /** Persist the GLOBAL permission-mode flags (shared by every session). */
  function saveModeFlags(flags: ModeFlags): void {
    const n = normalizeModeFlags(flags)
    if (n.permissionMode === undefined && n.confirmedAsk !== true) {
      // Empty / hello-ask: drop the key so sessionModeFlags falls through
      // to config.toml instead of treating ask as a write.
      removeKey(modeStorageKey(MODE_FLAGS_KEY))
      return
    }
    saveJSON(modeStorageKey(MODE_FLAGS_KEY), n)
  }

  /**
   * Persist a client-confirmed permission write (setMode / settings /
   * yolo_mode_changed echo). Non-ask → permissionMode; ask/normal →
   * `confirmedAsk` so a later maybeReseed does not re-push config.toml.
   */
  function persistConfirmedPermission(flags: ModeFlags): void {
    const n = normalizeModeFlags(flags)
    if (n.permissionMode !== undefined) {
      saveModeFlags(n)
      return
    }
    saveModeFlags({ confirmedAsk: true })
  }

  /** The global permission-mode flags this client last knew ({} when unknown). */
  function restoreModeFlags(): ModeFlags {
    return loadGlobalModeFlags()
  }

  function loadPlanModes(): Record<string, boolean> {
    const parsed = loadJSON<Record<string, boolean>>(modeStorageKey(PLAN_FLAGS_KEY), {})
    return parsed && typeof parsed === 'object' ? parsed : {}
  }

  /** Persist one session's plan-mode copy (replay is the authority, this is a hint). */
  function savePlanMode(sessionId: string, planMode: boolean): void {
    const map = loadPlanModes()
    map[sessionId] = planMode
    saveJSON(modeStorageKey(PLAN_FLAGS_KEY), map)
  }

  /** Clear one session's plan-mode copy. */
  function clearPlanMode(sessionId?: string): void {
    if (!sessionId) return
    const map = loadPlanModes()
    if (sessionId in map) {
      delete map[sessionId]
      saveJSON(modeStorageKey(PLAN_FLAGS_KEY), map)
    }
  }

  /** Restore one session's plan-mode copy ({} when unknown). */
  function restorePlanMode(sessionId?: string): Partial<Pick<ChatState, 'planMode'>> {
    if (!sessionId) return {}
    try {
      const v = loadPlanModes()[sessionId]
      return typeof v === 'boolean' ? { planMode: v } : {}
    } catch {
      return {}
    }
  }
  let planExit: { at: number; hostId?: string; sessionId?: string } | undefined
  function planOnWithinGrace(state?: ChatState): boolean {
    if (!planExit || Date.now() - planExit.at >= PLAN_EXIT_GRACE_MS) return false
    return !state || !planExit.sessionId || (planExit.hostId === state.hostId && planExit.sessionId === state.sessionId)
  }

  let cachedDefaultModeFlags: ModeFlags | undefined
  let cachedDefaultFlagsPromise: Promise<ModeFlags> | null = null

  /**
   * Fetch the client-global default permission flags (host /api/extensions/grok/settings,
   * shared cache in settings.ts). A FAILED fetch is NOT cached: the abort
   * window during host-switch / reconnect (abortInflight kills in-flight
   * fetches) must not permanently lose the config default — the next
   * caller simply retries. Only a resolved settings payload marks the
   * default as loaded.
   */
  /** Keep the permission-default cache in lockstep after a settings write. */
  function syncDefaultModeFlagsFromUi(ui: Record<string, unknown>): void {
    cachedDefaultModeFlags = permissionFlagsFromUi(ui)
    cachedDefaultFlagsPromise = Promise.resolve(cachedDefaultModeFlags)
  }

  function resetDefaultModeFlags() {
    bumpReseedGen()
    cachedDefaultModeFlags = undefined
    cachedDefaultFlagsPromise = null
  }

  function ensureDefaultModeFlags(): Promise<ModeFlags> {
    const promise = cachedDefaultFlagsPromise ??= ensureUiSettings().then((ui): ModeFlags => {
      if (promise !== cachedDefaultFlagsPromise) return {}
      if (uiSettingsLoaded()) {
        cachedDefaultModeFlags = permissionFlagsFromUi(ui)
        return cachedDefaultModeFlags
      }
      // Fetch failed (resolved {}): don't cache — retry next call.
      cachedDefaultFlagsPromise = null
      return {}
    })
    return cachedDefaultFlagsPromise
  }

  function consumeAgentInstance(agentStartedAt: number | undefined): {
    restarted: boolean
    saved: ModeFlags
  } {
    const saved = restoreModeFlags()
    if (typeof agentStartedAt !== 'number' || agentStartedAt <= 0) {
      return { restarted: false, saved }
    }
    const prev = currentAgentStamp()
    if (prev === String(agentStartedAt)) {
      return { restarted: false, saved }
    }
    saveStr(modeStorageKey(LAST_AGENT_STARTED_KEY), String(agentStartedAt))
    removeKey(modeStorageKey(MODE_FLAGS_KEY))
    return { restarted: true, saved }
  }

  let reseedGen = 0

  function currentAgentStamp(): string | null {
    return loadStr(modeStorageKey(LAST_AGENT_STARTED_KEY))
  }

  function alreadyReseeded(stamp: string | null): boolean {
    if (!stamp) return false
    return loadStr(modeStorageKey(RESEED_STAMP_KEY)) === stamp
  }

  function markReseeded(stamp: string | null): void {
    if (!stamp) return
    saveStr(modeStorageKey(RESEED_STAMP_KEY), stamp)
  }

  /**
   * After hello: if the host snapshot is still ask, push last-known /
   * config.toml non-ask onto the agent. The badge stays ask until setMode
   * succeeds — Shift+Tab bumps `reseedGen` so an in-flight seed cannot
   * overwrite a user cycle. At most one setMode per agent instance.
   */
  async function maybeReseedPermissionMode(
    set: SetState,
    get: () => ChatState,
    opts: { saved: ModeFlags; snapshotMode: unknown },
  ): Promise<void> {
    if (pane.target) return
    const state = get()
    const modes = feature(state, 'mode')
    if (!modes || !state.sessionId || currentRuntime(state)?.capabilities.sessionModes !== true) return
    const gen = ++reseedGen
    const current = currentExtension(get, modes.key)
    const defaults = await ensureDefaultModeFlags()
    if (gen !== reseedGen || !current()) return
    const snap = permissionModeFromSnapshot(opts.snapshotMode)
    if (permissionOf(snap) !== 'ask') {
      markReseeded(currentAgentStamp())
      return
    }
    const seedFrom = sessionModeFlags(opts.saved, defaults)
    const seed = permissionSeedMeta(seedFrom)
    if (!seed) return
    const stamp = currentAgentStamp()
    if (alreadyReseeded(stamp)) return
    if (gen !== reseedGen || !current()) return
    const paint = (flags: ModeFlags, confirmed?: RuntimeModes) => {
      if (gen !== reseedGen || !current()) return
      markReseeded(stamp)
      const now = get()
      set({
        ...flags,
        ...confirmedRuntimeMode(now, confirmed),
      })
      // historyLoading skips the store subscriber — persist here so the
      // successful write survives a refresh even if replay is in flight.
      persistConfirmedPermission({ permissionMode: permissionOf(get()) })
    }
    try {
      const confirmed = await transport.setRuntimeMode(viewRuntime(state), state.sessionId, {
        permission: seed.yoloMode ? 'always-approve' : 'auto',
      })
      paint(seed.yoloMode ? YOLO_FLAGS : AUTO_FLAGS, confirmed)
    } catch {
      /* leave the badge as the agent echo; do not paint a failed write */
    }
  }

  async function applyLivePermission(set: SetState, get: () => ChatState, mode: PermissionModeLabel) {
    bumpReseedGen()
    const state = get()
    const modes = feature(state, 'mode')
    if (!state.sessionId || !modes || currentRuntime(state)?.capabilities.sessionModes !== true) return
    const current = currentExtension(get, modes.key)
    let confirmed: RuntimeModes | undefined
    try {
      confirmed = await transport.setRuntimeMode(viewRuntime(state), state.sessionId, {
        permission: mode === 'ask' ? 'normal' : mode,
      })
    } catch {
      if (current()) throw new Error('默认已写入，但当前会话未能切到 ' + mode + '，请核对状态')
      return
    }
    if (!current()) return
    const now = get()
    set({
      permissionMode: mode === 'ask' ? undefined : mode,
      ...confirmedRuntimeMode(now, confirmed),
    })
    persistConfirmedPermission({ permissionMode: permissionOf(get()) })
    markReseeded(currentAgentStamp())
  }

  function bumpReseedGen(): number {
    return ++reseedGen
  }

  function currentReseedGen(): number {
    return reseedGen
  }

  function markPlanExitApproved(state?: ChatState): void {
    planExit = { at: Date.now(), hostId: state?.hostId, sessionId: state?.sessionId }
  }

  /** 测试用：清掉 exit_plan_mode 宽限期，避免用例互相污染。 */
  function resetPlanExitApprovedForTest(): void {
    planExit = undefined
  }

  return {
    modeStorageKey, loadGlobalModeFlags, saveModeFlags, persistConfirmedPermission, restoreModeFlags,
    loadPlanModes, savePlanMode, clearPlanMode, restorePlanMode, planOnWithinGrace,
    syncDefaultModeFlagsFromUi, resetDefaultModeFlags, ensureDefaultModeFlags, consumeAgentInstance,
    currentAgentStamp, alreadyReseeded, markReseeded, maybeReseedPermissionMode, applyLivePermission,
    bumpReseedGen, currentReseedGen, markPlanExitApproved, resetPlanExitApprovedForTest,
  }
})

export const {
  modeStorageKey, loadGlobalModeFlags, saveModeFlags, persistConfirmedPermission, restoreModeFlags,
  loadPlanModes, savePlanMode, clearPlanMode, restorePlanMode, planOnWithinGrace,
  syncDefaultModeFlagsFromUi, resetDefaultModeFlags, ensureDefaultModeFlags, consumeAgentInstance,
  currentAgentStamp, alreadyReseeded, markReseeded, maybeReseedPermissionMode, applyLivePermission,
  bumpReseedGen, currentReseedGen, markPlanExitApproved, resetPlanExitApprovedForTest,
} = modesFor()
