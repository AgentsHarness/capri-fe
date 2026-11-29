import { transport } from '../../api/client'
import type { ChatState, SetState } from './types'
import { planOnWithinGrace } from './modePersist'
import {
  isKnownPermissionMode,
  isPlanPermissionSignal,
  normalizePermissionMode,
  permissionOf,
  type PermissionMode,
} from './modeView'

/** Global permission-mode flags (single object, all sessions share it). */
export const ENABLE_ALWAYS_APPROVE_OPTION_ID = 'enable-always-approve'

/** Wire kind of the ACP AllowOnce option (serde snake_case — the fake
 *  host ships `"kind": "allow_once"`; the prompter's option ids are the
 *  kebab form `allow-once`). Matches both. */
export const ALLOW_ONCE_KIND_RE = /^allow[-_]once$/i

/** Known non-plan permission spellings (a permission payload with one of
 *  these means the agent is NOT in plan mode). */
export const NON_PLAN_MODES = new Set([
  'ask',
  'default',
  'normal',
  'always-approve',
  'always_approve',
  'yolo',
  'auto',
  'auto-approve',
  'auto_approve',
])

type ModePatch = Partial<Pick<ChatState, 'planMode' | 'permissionMode'>>

function readField(
  o: Record<string, unknown>,
  ...keys: string[]
): unknown {
  for (const k of keys) {
    const v = o[k]
    if (v !== undefined && v !== null) return v
  }
  return undefined
}

function booleanField(o: Record<string, unknown>, ...keys: string[]): boolean | undefined {
  const v = readField(o, ...keys)
  return typeof v === 'boolean' ? v : undefined
}

/**
 * 权限信号的最终规范值。旧模型的 yolo/auto 是两个独立布尔，展示时的
 * 优先级是 yolo > permission=always-approve > auto > permission=auto；
 * 这里保持同一优先级，只把结果收敛成一个 permissionMode。
 */
function permissionFromSignals(
  permission: PermissionMode | undefined,
  yolo: boolean | undefined,
  auto: boolean | undefined,
): PermissionMode | undefined {
  if (permission === undefined && yolo === undefined && auto === undefined) {
    return undefined
  }
  if (yolo === true || permission === 'always-approve') return 'always-approve'
  if (auto === true || permission === 'auto') return 'auto'
  return 'ask'
}

/**
 * 通知类载荷（yolo_mode_changed）的缺键合并：host 的 leave-auto 只发
 * `{auto_mode:false, permission_mode:'ask'}` 且故意省略 yolo_mode，必须
 * 保住当前 always-approve；反过来单发 `auto_mode:false` 也不能抹掉
 * plan 里叠着的 always。返回 null 表示载荷没有权限信号，保持原值。
 */
function mergePermission(
  state: Pick<ChatState, 'permissionMode'>,
  rawPermission: string | undefined,
  yolo: boolean | undefined,
  auto: boolean | undefined,
): PermissionMode | null {
  if (rawPermission === undefined && yolo === undefined && auto === undefined) {
    return null
  }
  const current = permissionOf(state)
  const known = isKnownPermissionMode(rawPermission)
  const permission = known ? normalizePermissionMode(rawPermission) : undefined
  let nextYolo = yolo
  let nextAuto = auto
  // permissionMode 是权限维度的权威：布尔键缺席时由它推导，否则缺键
  // 合并会保留旧的 always-approve。plan 不参与权限推导。
  if (known && nextYolo === undefined && nextAuto === undefined) {
    if (permission === 'always-approve') {
      nextYolo = true
      nextAuto = false
    } else if (permission === 'auto') {
      nextYolo = false
      nextAuto = true
    } else {
      nextYolo = false
      nextAuto = false
    }
  }
  const finalYolo = nextYolo ?? current === 'always-approve'
  const finalAuto = nextAuto ?? current === 'auto'
  if (finalYolo || permission === 'always-approve') return 'always-approve'
  if (finalAuto || permission === 'auto') return 'auto'
  return 'ask'
}

/**
 * Best-effort plan/permission flags out of an opaque `modes` payload
 * (hello / ready / modes_update). The host may ship the mode state under
 * several key spellings; anything unrecognized is left alone so the local
 * `planMode` value survives. `permissionMode:'plan'` only raises planMode;
 * it never becomes the permission value.
 */
export function extractModeFlags(modes: unknown): ModePatch | null {
  if (!modes || typeof modes !== 'object' || Array.isArray(modes)) return null
  const o = modes as Record<string, unknown>
  const out: ModePatch = {}
  const plan = readField(o, 'planMode', 'plan_mode', 'isPlanMode')
  if (typeof plan === 'boolean') out.planMode = plan

  // Explicitly permission-y keys; the generic `mode` key is only trusted
  // for plan-mode derivation below.
  const rawPerm = readField(o, 'permissionMode', 'permission_mode', 'modeId', 'mode_id')
  let permission: PermissionMode | undefined
  let hasPermissionKey = false
  if (typeof rawPerm === 'string' && rawPerm) {
    hasPermissionKey = true
    if (isPlanPermissionSignal(rawPerm)) {
      out.planMode = true
    } else if (isKnownPermissionMode(rawPerm)) {
      permission = normalizePermissionMode(rawPerm)
      out.planMode = false
    }
    // Unknown ids are session-mode ids for modes we don't model — they
    // cannot clear a known permission value.
  }

  // `mode`/'current_mode' as a plan indicator only (e.g. { mode: 'plan' }).
  const mode = readField(o, 'mode', 'currentMode', 'current_mode')
  if (typeof mode === 'string' && mode) {
    if (mode === 'plan') out.planMode = true
    else if (NON_PLAN_MODES.has(mode)) out.planMode = false
  }

  // The agent's session-mode catalog uses `currentModeId` (session/new|load
  // `modes` AND the stored current_mode_update update — both carry
  // {currentModeId} directly). Plan is only `plan`; every other id (default /
  // ask / auto / always-approve / unknown custom modes) is not plan — same
  // as TUI SessionMode::from_id (unknown → Default). The agent also mirrors
  // permission modes as session-mode ids ('auto' / 'always-approve' / 'yolo'),
  // so those restore the permission value when no explicit permissionMode
  // key is present.
  const currentMode = readField(o, 'currentModeId', 'current_mode_id')
  if (typeof currentMode === 'string' && currentMode) {
    out.planMode = currentMode === 'plan'
    if (!hasPermissionKey) {
      if (currentMode === 'auto') permission = 'auto'
      else if (
        currentMode === 'always-approve' ||
        currentMode === 'always_approve' ||
        currentMode === 'yolo'
      ) {
        permission = 'always-approve'
      }
    }
  }

  const yolo = booleanField(o, 'yoloMode', 'yolo_mode')
  const auto = booleanField(o, 'autoMode', 'auto_mode')
  const normalized = permissionFromSignals(permission, yolo, auto)
  if (normalized !== undefined) out.permissionMode = normalized
  return Object.keys(out).length > 0 ? out : null
}

/**
 * Session-mode channel patch (modes_update / current_mode_update /
 * hello|ready modes / session-load modes) — extractModeFlags plus two
 * guarantees that keep the composer's plan flag honest:
 *
 *  1. plan ON right after an exit_plan_mode approval is dropped: the
 *     approval response is causally later than any in-flight pre-exit
 *     broadcast (SSE and the approval HTTP round-trip are separate
 *     channels, so a queued 'plan' event can land after the local
 *     clear). See PLAN_EXIT_GRACE_MS.
 *  2. plan OFF authoritatively clears a lingering legacy permissionMode
 *     'plan' (from an older FE record) so the composer's `inPlan` cannot
 *     stay true against the session-mode truth. A permissionMode the
 *     payload itself carries is left alone.
 */
export function sessionModesPatch(
  get: () => ChatState,
  modes: unknown,
): ModePatch | null {
  const flags = extractModeFlags(modes)
  if (!flags) return null
  if (flags.planMode === true && planOnWithinGrace()) {
    delete flags.planMode
  }
  if (
    flags.planMode === false &&
    flags.permissionMode === undefined &&
    isPlanPermissionSignal(get().permissionMode)
  ) {
    return { ...flags, permissionMode: undefined }
  }
  return Object.keys(flags).length > 0 ? flags : null
}

/**
 * Apply a yolo_mode_changed notification (or a cross-tab persisted flag
 * record). Booleans from old host builds are normalized into the single
 * permissionMode dimension; a payload without any permission signal leaves
 * the current permission untouched.
 */
export function applyModeFlags(set: SetState, p: Record<string, unknown>): void {
  const rawPerm = readField(p, 'permissionMode', 'permission_mode')
  const planSignal =
    typeof rawPerm === 'string' && rawPerm !== '' && isPlanPermissionSignal(rawPerm)
  // Within the exit_plan_mode grace window a stale pre-exit 'plan' value
  // (SSE vs. the approval HTTP round-trip are separate channels) must
  // neither resurrect planMode nor re-write the permission value.
  const stalePlan = planSignal && planOnWithinGrace()
  const permission =
    typeof rawPerm === 'string' && rawPerm !== '' && !planSignal && !stalePlan
      ? rawPerm
      : undefined
  const yolo = booleanField(p, 'yoloMode', 'yolo_mode')
  const auto = booleanField(p, 'autoMode', 'auto_mode')
  set((s) => {
    const patch: ModePatch = {}
    if (planSignal && !stalePlan) patch.planMode = true
    const next = mergePermission(s, permission, yolo, auto)
    if (next !== null) patch.permissionMode = next
    return patch
  })
}

/** Turn always-approve ON (TUI set_yolo_mode(true) pipeline). Mode ids
 *  tried in order across host builds: always_approve → yolo →
 *  always-approve (host /api/set-mode → _x.ai/yolo_mode_changed; the
 *  agent echoes the flags back and the SSE handler refreshes the badge).
 *  Optimistic local permission mirrors the echo. Returns true on success. */
export async function turnOnAlwaysApprove(
  set: SetState,
  planning: boolean,
  sessionId?: string,
): Promise<boolean> {
  set({
    permissionMode: 'always-approve',
    statusText: planning ? '已切换到 plan·always-approve 模式' : '已切换到 always-approve 模式',
  })
  for (const modeId of ['always-approve', 'always_approve', 'yolo']) {
    try {
      await transport.setMode(modeId, sessionId)
      return true
    } catch {
      // try the next candidate id
    }
  }
  return false
}

/** TUI set_yolo_mode(true) queue drain: with always-approve on, every
 *  queued permission request is auto-approved with its first AllowOnce
 *  option (the prepended enable-always-approve row has kind allow_once,
 *  so it qualifies first, exactly like the TUI's drain); a request
 *  without one is cancelled (never an AllowAlways grant). Responds
 *  directly on the transport so the flip never re-fires per drained
 *  request; a failed response stays pending (the user can still answer
 *  it). */
export async function drainPendingForYolo(set: SetState, get: () => ChatState): Promise<void> {
  const pending = get().pending
  if (pending.length === 0) return
  const answered = new Set<string>()
  for (const r of pending) {
    const opts = (r.params?.options as
      | Array<{ optionId?: string; kind?: string }>
      | undefined)
    const allow = opts?.find(
      (o) =>
        ALLOW_ONCE_KIND_RE.test(o.kind ?? '') ||
        ALLOW_ONCE_KIND_RE.test(o.optionId ?? ''),
    )
    try {
      await transport.respondPermission(
        r.requestId,
        allow ? allow.optionId : undefined,
        allow ? false : true,
        undefined,
        undefined,
      )
      answered.add(r.requestId)
    } catch {
      // keep it pending — the user can still answer it
    }
  }
  if (answered.size > 0) {
    set({ pending: get().pending.filter((p) => !answered.has(p.requestId)) })
  }
}
