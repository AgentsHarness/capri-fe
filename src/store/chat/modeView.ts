/**
 * 模式状态的唯一读取层。store 只保留两个维度：
 * - `planMode`：独立开关，可与任意权限叠加（plan·auto / plan·always）；
 * - `permissionMode`：规范化为 ask / auto / always-approve，undefined = 未知（按 ask）。
 *
 * 旧快照 / 旧 localStorage 里的 yoloMode、autoMode 只在这里做只读兼容，
 * 不再进入 ChatState。
 */

export type PermissionMode = 'ask' | 'auto' | 'always-approve'

/** 权限菜单 / setMode 的 id 拼写：ask 在 UI 上是 normal。 */
export type PermissionModeId = 'normal' | 'auto' | 'always-approve'

export function permissionPresetLabel(id: string, fallback = id) {
  switch (id) {
    case 'read-only': return '只读'
    case 'workspace-write': return '工作区可写'
    case 'danger-full-access': return '完全访问'
    case 'auto': return '帮我审批'
    case 'custom': return '自定义权限'
    default: return fallback
  }
}

const DSH_BUILTIN_PRESETS: Record<string, { name: string; description: string }> = {
  standard: { name: '标准模式', description: '搜索、编辑文件和运行命令' },
  chat: { name: '聊天模式', description: '日常问答、联网搜索和阅读链接' },
  ptc: { name: 'PTC 模式', description: '通过代码批量调用工具、处理结果' },
  minimal: { name: '极简模式', description: '使用持久终端和图片读取工具' },
  cordis: { name: '创造模式', description: '为 DSH 编写插件、定制工具和提示词' },
}

export function agentPresetLabel(id: string | undefined, row?: { name?: string }) {
  const name = row?.name?.trim()
  if (name) return name
  if (!id) return ''
  if (id in DSH_BUILTIN_PRESETS) return DSH_BUILTIN_PRESETS[id].name
  if (id === 'build') return 'Build'
  if (id === 'plan') return 'Plan'
  return id
}

export function agentPresetDescription(id: string, row?: { description?: string }) {
  return row?.description?.trim() || DSH_BUILTIN_PRESETS[id]?.description || undefined
}

export interface ModeView {
  planMode?: boolean
  permissionMode?: string
}

/** 四字段时代的只读形状（旧持久化记录 / 旧 wire 快照）。 */
export interface LegacyModeView extends ModeView {
  yoloMode?: boolean
  autoMode?: boolean
}

const ALWAYS_APPROVE_ALIASES = new Set([
  'always-approve',
  'always_approve',
  'alwaysapprove',
  'yolo',
])
const AUTO_ALIASES = new Set(['auto', 'auto-approve', 'auto_approve'])
const ASK_ALIASES = new Set(['ask', 'default', 'normal'])

/** wire / localStorage 的权限拼写 → 规范值；未知一律按 ask。 */
export function normalizePermissionMode(raw: unknown): PermissionMode {
  if (typeof raw !== 'string') return 'ask'
  const v = raw.trim().toLowerCase()
  if (ALWAYS_APPROVE_ALIASES.has(v)) return 'always-approve'
  if (AUTO_ALIASES.has(v)) return 'auto'
  return 'ask'
}

/** 是否为可识别的权限值（`plan` 是 plan 信号，不算权限值）。 */
export function isKnownPermissionMode(raw: unknown): boolean {
  if (typeof raw !== 'string') return false
  const v = raw.trim().toLowerCase()
  return (
    ASK_ALIASES.has(v) ||
    ALWAYS_APPROVE_ALIASES.has(v) ||
    AUTO_ALIASES.has(v)
  )
}

/** wire 的 `permissionMode: 'plan'` 只表示 plan ON，不进入权限值。 */
export function isPlanPermissionSignal(raw: unknown): boolean {
  return typeof raw === 'string' && raw.trim().toLowerCase() === 'plan'
}

/**
 * 权限维度的单一读取入口。旧 yolo/auto 布尔仅用于兼容旧快照：
 * yolo 优先，其次权限值里的 always-approve，再 auto。
 */
export function permissionOf(
  state: LegacyModeView | null | undefined,
): PermissionMode {
  if (!state) return 'ask'
  const permission = normalizePermissionMode(state.permissionMode)
  if (state.yoloMode === true) return 'always-approve'
  if (permission === 'always-approve') return 'always-approve'
  if (state.autoMode === true) return 'auto'
  return permission === 'auto' ? 'auto' : 'ask'
}

export function inPlan(state: ModeView | null | undefined): boolean {
  return state?.planMode === true || isPlanPermissionSignal(state?.permissionMode)
}

export function inAlwaysApprove(
  state: LegacyModeView | null | undefined,
): boolean {
  return permissionOf(state) === 'always-approve'
}

export function inAuto(state: LegacyModeView | null | undefined): boolean {
  return permissionOf(state) === 'auto'
}

/** 规范权限值 → 菜单 id（ask ↔ normal）。 */
export function permissionModeId(permission: PermissionMode): PermissionModeId {
  return permission === 'ask' ? 'normal' : permission
}

/** 菜单 id → 规范权限值。 */
export function permissionModeFromId(
  id: PermissionModeId | string | undefined,
): PermissionMode {
  return id === 'auto' || id === 'always-approve' ? id : 'ask'
}
