import type { ExtensionKey, SESSION_PATH } from '../../types/session.generated'
import type { Target } from '../../types/session.payloads.generated'
import type { TransportCore } from '../../transport'
import { newIdempotencyKey } from '../../idempotency'
import { postResult, unwrapExtResult } from '../core'

type NativePath = Extract<typeof SESSION_PATH[keyof typeof SESSION_PATH], `/api/extensions/${string}`>
type Format = 'text' | 'multiline' | 'integer' | 'number' | 'object' | 'array' | 'json' | 'lines' | 'boolean' | 'password' | 'recording'
export type Field = {
  name: string
  label: string
  format?: Format
  optional?: boolean
  /** Selects other controls but is not a provider argument. */
  local?: boolean
  choices?: readonly string[]
  choiceLabels?: Readonly<Record<string, string>>
  initial?: string | boolean
  hint?: string
  sessionChoices?: 'other' | 'workspace'
  min?: number
  max?: number
  when?: { key: string; values: readonly (string | boolean)[] }
}

export type NativeAction = {
  title: string
  path: NativePath
  key: ExtensionKey
  action?: string
  fields?: readonly Field[]
  write?: boolean
  workspace?: 'gitWrite' | 'gitSync' | 'mkdir' | 'worktree'
  confirm?: string
  description?: string
  /** Most mutations need an idle peer. Some control a running job or turn. */
  live?: boolean
  /** Short-lived controls only affect an existing native job. */
  transient?: boolean
  timeoutMs?: number
  filename?: string
  /** Some native calls name the session directory twice. */
  directoryKey?: 'sourceCwd' | 'workspaceDirectory'
}
export type ActionSection = { name: string; actions: readonly NativeAction[] }
export type StreamControls = { read: NativeAction; stop: NativeAction; input?: NativeAction; audio?: NativeAction }
export type ActionDraft = Record<string, string | boolean>

export function relevantFields(action: NativeAction, draft: ActionDraft) {
  // Controllers precede their dependents. A hidden control can retain its
  // draft when toggled back on, but cannot activate fields while hidden.
  const visible = new Set<string>()
  return action.fields?.filter(({ name, when }) => {
    if (when && (!visible.has(when.key) || !when.values.includes(draft[when.key]))) return false
    visible.add(name)
    return true
  }) ?? []
}

export function operation(key: ExtensionKey, path: NativePath, defaults: Partial<NativeAction> = {}) {
  return (action: string, title: string, fields: Field[] = [], options: Partial<NativeAction> = {}): NativeAction => ({
    ...defaults, ...options, key, path, action, title, fields,
  })
}

export function field(name: string, label: string, format: Format = 'text', options: Partial<Field> = {}): Field {
  return { name, label, format, ...options }
}
export function optional(name: string, label: string, format: Format = 'text', options: Partial<Field> = {}): Field {
  return field(name, label, format, { optional: true, ...options })
}
export function check(name: string, label: string, initial = false): Field {
  return field(name, label, 'boolean', { initial })
}
export function optionalCheck(name: string, label: string): Field {
  return optional(name, label, 'boolean', { choices: ['true', 'false'], choiceLabels: { true: '是', false: '否' } })
}
export function select(name: string, label: string, choices: readonly string[], initial = choices[0]): Field {
  return { name, label, choices, initial }
}

// LAN HTTP can use getRandomValues but may lack the secure-context UUID API.
function freshUuid() {
  if (typeof globalThis.crypto?.randomUUID === 'function') return crypto.randomUUID()
  const bytes = globalThis.crypto?.getRandomValues(new Uint8Array(16))
  if (!bytes) return ''
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  const hex = Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

export function initialDraft(action: NativeAction, target: Target): ActionDraft {
  const draft: ActionDraft = {}
  for (const item of action.fields ?? []) {
    if (item.initial === '$uuid') draft[item.name] = freshUuid()
    else draft[item.name] = item.initial === '$cwd' ? target.cwd ?? '' : item.initial ?? ''
  }
  return draft
}

function parse(item: Field, value: string | boolean | undefined) {
  if (item.format === 'boolean') {
    if (item.optional && (value === '' || value === undefined)) return
    return value === true || value === 'true'
  }
  const text = typeof value === 'string' ? value : ''
  const trimmed = text.trim()
  if (item.format === 'multiline' && text.length > 0) return text
  if (!trimmed) {
    if (item.optional) return
    throw new Error('请填写' + item.label)
  }
  if (item.choices && !item.choices.includes(trimmed)) throw new Error(item.label + '选项无效')
  switch (item.format) {
    case 'integer':
    case 'number': {
      const n = Number(trimmed)
      if (!Number.isFinite(n) || (item.format === 'integer' && !Number.isSafeInteger(n)) ||
          (item.min != null && n < item.min) || (item.max != null && n > item.max)) throw new Error(item.label + '数值无效')
      return n
    }
    case 'lines': return text.split(/\r?\n/).map(s => s.trim()).filter(Boolean)
    case 'object':
    case 'array':
    case 'json': {
      let result: unknown
      try { result = JSON.parse(text) } catch { throw new Error(item.label + '需要有效的 JSON') }
      if (item.format === 'array' && !Array.isArray(result)) throw new Error(item.label + '需要 JSON 数组')
      if (item.format === 'object' && (!result || typeof result !== 'object' || Array.isArray(result))) throw new Error(item.label + '需要 JSON 对象')
      return result
    }
    case 'password': return text
    default: return trimmed
  }
}

export function actionBody(item: NativeAction, draft: ActionDraft, target: Target, runtimeId: string) {
  const body: Record<string, unknown> = {}
  for (const field of relevantFields(item, draft)) {
    const value = parse(field, draft[field.name])
    if (value !== undefined && !field.local) body[field.name] = value
  }
  if (item.action) body.action = item.action
  if (item.directoryKey) body[item.directoryKey] = target.cwd
  return { ...body, sessionId: target.sessionId, cwd: target.cwd, runtimeId }
}

// Both path and grant come from this build's provider catalog. No server or
// form field can supply a URL, method, session identity or capability.
export function nativeRpc(runtimeId: string, sections: readonly ActionSection[]) {
  const allowed = new Set(sections.flatMap(group => group.actions))
  return async function (this: TransportCore, item: NativeAction, target: Target, draft: ActionDraft, signal?: AbortSignal) {
    if (!allowed.has(item) || item.path.split('/')[3] !== runtimeId ||
        !item.key.startsWith(runtimeId + '.') || !target.sessionId || !target.cwd) throw new Error('操作与当前会话不匹配')
    const result = await postResult(this, item.path, actionBody(item, draft, target, runtimeId), {
      signal,
      timeoutMs: item.timeoutMs ?? 120000,
      idempotencyKey: item.write ? newIdempotencyKey() : undefined,
    })
    // CLI results are already unwrapped. A batch may itself contain a
    // result field alongside its native session ID and stop reason.
    if (runtimeId !== 'grok' || item.key === 'grok.batch' || item.key.startsWith('grok.system') ||
        item.key.startsWith('grok.plugins.') || item.key.startsWith('grok.terminal')) return result
    return unwrapExtResult<unknown>(result)
  }
}
