import type { ModelOption } from '../../api/types'
import type { ChatState } from './types'

export function modelTitle(rows: ModelOption[], row: ModelOption) {
  if (!row.name) return formatModelIdDetail(row.modelId)
  return rows.some((other) => other.modelId !== row.modelId && other.name?.toLowerCase() === row.name?.toLowerCase())
    ? `${row.name} · ${formatModelIdDetail(row.modelId)}` : row.name
}

/** Primary label for a model row: never inline the disambiguating detail. */
export function modelRowTitle(row: ModelOption) {
  return row.name || formatModelIdDetail(row.modelId)
}

/** Format opaque JSON-array model IDs (e.g. DSH `["provider","model"]` tuples) cleanly for display. */
export function formatModelIdDetail(modelId: string): string {
  const trimmed = modelId.trim()
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (Array.isArray(parsed) && parsed.length > 0 && parsed.every((part): part is string => typeof part === 'string')) {
        const parts = parsed.map((part) => part.trim()).filter(Boolean)
        if (parts.length > 0) return parts.join(' / ')
      }
    } catch {
      // Keep raw modelId when it is not a valid JSON string array.
    }
  }
  return modelId
}

/**
 * Secondary gray line for duplicate model names. Use the model id when it is
 * distinct; when even the id repeats, use the request endpoint instead.
 */
export function modelRowDetail(rows: ModelOption[], row: ModelOption): string | undefined {
  const label = modelRowTitle(row).toLowerCase()
  const sameName = rows.filter((other) => modelRowTitle(other).toLowerCase() === label)
  if (sameName.length <= 1) return
  const sameId = sameName.filter((other) => other.modelId === row.modelId)
  if (sameId.length <= 1) return formatModelIdDetail(row.modelId)
  const baseUrl = row.baseUrl?.trim()
  return baseUrl || undefined
}

/**
 * Display name for a model id via the current catalog (id fallback).
 */
export function modelDisplayName(getStore: () => ChatState, modelId: string): string {
  const rows = getStore().models
  const row = rows.find((m) => m.modelId === modelId)
  return row ? modelTitle(rows, row) : formatModelIdDetail(modelId)
}

/**
 * `模型名(effort)` — parens only when an effort is known.
 */
export function modelLabel(name: string, effort?: string | null): string {
  return effort ? `${name}(${effort})` : name
}

/**
 * Context-window menu for a model, empty when there is nothing to choose.
 *
 * Mirrors the TUI (`ModelState::context_window_options` + `has_selectable_windows`):
 * the agent lists a model's selectable windows in `_meta.contextWindows` and
 * only sends the key when there is more than one, so a single-entry list is
 * not a menu. Hard-coding window sizes here instead would offer values the
 * model does not declare, and `session/set_model` answers those with
 * invalid_params — failing the whole switch, not just the window.
 */
export function contextWindowOptions(model?: ModelOption): number[] {
  const windows = model?.contextWindows ?? []
  return windows.length > 1 ? windows : []
}

/**
 * The window in effect for a model: the session's explicit selection when the
 * model still lists it, else the model's default (`totalContextTokens`).
 * Mirrors `ModelState::get_context_window`.
 */
export function activeContextWindow(model?: ModelOption): number | undefined {
  if (!model) return undefined
  const selection = model.contextWindowSelection
  if (selection != null && selection > 0 && (selection === model.contextWindow || contextWindowOptions(model).includes(selection))) {
    return selection
  }
  return model.contextWindow != null && model.contextWindow > 0 ? model.contextWindow : undefined
}

/** `256k` / `1m` / raw count — the TUI's `format_window`. */
export function formatContextWindow(tokens: number): string {
  if (tokens >= 1_000_000 && tokens % 1_000_000 === 0) {
    return `${tokens / 1_000_000}m`
  }
  if (tokens >= 1_000 && tokens % 1_000 === 0) {
    return `${tokens / 1_000}k`
  }
  return String(tokens)
}
export const BUILTIN_REASONING_EFFORTS: ModelOption['reasoningEfforts'] = [
  { id: 'xhigh', label: 'xhigh', value: 'xhigh' },
  { id: 'high', label: 'high', value: 'high' },
  { id: 'medium', label: 'medium', value: 'medium' },
  { id: 'low', label: 'low', value: 'low' },
]

type SessionModelPatch = Partial<Pick<ChatState, 'models' | 'modelName' | 'currentModelId' | 'reasoningEffort'>>

/** The Host publishes the same session model snapshot on hello, ready and resume. */
export function applySessionModelState(models: unknown): SessionModelPatch {
  if (!models || typeof models !== 'object') return {}
  const state = models as Record<string, unknown>
  const current = state.currentModelId ?? state.current_model_id
  const list = state.availableModels ?? state.available_models
  const effort = state.reasoningEffort ?? state.reasoning_effort
  if (typeof current !== 'string' && !Array.isArray(list) && typeof effort !== 'string') return {}

  const currentModelId = typeof current === 'string' ? current : undefined
  const catalog = Array.isArray(list) ? sessionCatalog(list, currentModelId) : undefined
  // A selection without an effort clears the previous session's suffix.
  const patch: SessionModelPatch = {
    reasoningEffort: typeof effort === 'string' ? effort.trim() || undefined : catalog?.currentEffort,
  }
  if (catalog) patch.models = catalog.models
  if (currentModelId != null) {
    patch.currentModelId = currentModelId
    const rows = catalog?.models ?? []
    const row = rows.find((item) => item.modelId === currentModelId)
    const name = state.currentModelName ?? state.current_model_name ?? state.modelName ?? state.model_name
    const label = typeof name === 'string' ? name.trim() : ''
    if (currentModelId.trim()) patch.modelName = row?.name ? modelTitle(rows, row) : label || formatModelIdDetail(currentModelId.trim())
  }
  return patch
}

/** Normalize one effort entry from model meta (id/value/label variants). */
export function normalizeEffortOption(raw: unknown): {
  id: string
  label: string
  value: string
  default?: boolean
} | null {
  if (typeof raw === 'string' && raw.trim()) {
    // Labels are display text, while selector values must round-trip exactly.
    return { id: raw, label: raw.trim(), value: raw }
  }
  if (!raw || typeof raw !== 'object') return null
  const o = raw as Record<string, unknown>
  const rawId = typeof o.id === 'string' && o.id.trim() ? o.id : undefined
  const value = typeof o.value === 'string' && o.value.trim() ? o.value : rawId
  if (!value) return null
  const id = rawId ?? value
  const label =
    (typeof o.label === 'string' && o.label.trim()) ||
    (typeof o.name === 'string' && o.name.trim()) ||
    id.trim()
  return {
    id,
    label,
    value,
    ...(o.default === true ? { default: true } : {}),
  }
}

/** Non-negative token count from a wire number or numeric string, else undefined. */
function tokenCount(raw: unknown): number | undefined {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : undefined
  if (typeof raw === 'string' && raw.trim() !== '' && !Number.isNaN(Number(raw))) {
    return Number(raw)
  }
  return undefined
}

/**
 * Selectable context windows from a model's meta (`contextWindows`).
 * Entries that are not positive integers are dropped; an empty result means
 * the model offers no choice.
 */
function normalizeContextWindows(raw: unknown): number[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const windows = raw
    .map(tokenCount)
    .filter((w): w is number => w != null && w > 0)
  return windows.length > 0 ? windows : undefined
}

/** Native model rows carry context and effort options in their own metadata. */
function sessionCatalog(list: unknown[], currentModelId?: string) {
  let currentEffort: string | undefined
  const out: ModelOption[] = []
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue
    const r = raw as Record<string, unknown>
    const id =
      (typeof r.modelId === 'string' && r.modelId) ||
      (typeof r.model_id === 'string' && r.model_id) ||
      ''
    if (!id) continue
    // ACP ModelInfo.meta serializes as `_meta` on some crates and `meta`
    // on others — accept both.
    const rm =
      ((r._meta as Record<string, unknown> | undefined) ??
        (r.meta as Record<string, unknown> | undefined) ??
        {}) as Record<string, unknown>
    const supports = rm.supportsReasoningEffort ?? rm.supports_reasoning_effort
    const options = Array.isArray(rm.reasoningEfforts) ? rm.reasoningEfforts : rm.reasoning_efforts
    const normalized = Array.isArray(options) ? options.map(normalizeEffortOption) : []
    const parsed = normalized.filter((opt) => opt != null)
    const effort = typeof rm.reasoningEffort === 'string' ? rm.reasoningEffort : rm.reasoning_effort
    const reasoningEffort = typeof effort === 'string' ? effort : undefined
    if (id === currentModelId) {
      // A plain list of strings or the built-in menu only advertises choices.
      const first = Array.isArray(options) && typeof options[0] === 'object' ? normalized[0] : undefined
      currentEffort = reasoningEffort?.trim() || (parsed.find((opt) => opt.default) ?? first)?.value
    }
    // TUI: supported + empty/unusable list → built-in low..xhigh menu.
    // Unsupported → no effort row (even if a list was present).
    let efforts: ModelOption['reasoningEfforts']
    if (supports === true) {
      efforts = parsed.length > 0 ? parsed : BUILTIN_REASONING_EFFORTS
    } else if (supports !== false && parsed.length > 0) {
      // Some payloads only ship the list without the bool flag.
      efforts = parsed
    } else {
      efforts = undefined
    }
    out.push({
      modelId: id,
      name: typeof r.name === 'string' ? r.name : undefined,
      description: typeof r.description === 'string' ? r.description : undefined,
      agentType: typeof rm.agentType === 'string' ? rm.agentType : undefined,
      baseUrl: typeof r.baseUrl === 'string' ? r.baseUrl : typeof r.base_url === 'string' ? r.base_url : undefined,
      // TUI context bar total: model meta.totalContextTokens (may be a
      // number or a numeric string across crates).
      contextWindow: tokenCount(rm.totalContextTokens),
      // Selectable windows (meta.contextWindows) and the session's own pick
      // (meta.contextWindow). Neither is invented locally: the agent rejects
      // an undeclared window and fails the whole model switch.
      contextWindows: normalizeContextWindows(rm.contextWindows),
      contextWindowSelection: tokenCount(rm.contextWindow),
      reasoningEffort,
      supportsReasoningEffort: supports === true || !!efforts?.length,
      available: r.available === false || rm.userSelectable === false || rm.disabled === true || rm.hidden === true ? false : undefined,
      supportsImages: typeof rm.supportsImages === 'boolean' ? rm.supportsImages : undefined,
      reasoningEfforts: efforts,
    })
  }
  return { models: out, currentEffort }
}

/**
 * The model + reasoning-effort a session should display, read from ACP
 * `configOptions` (the `config_option_update` / config_options_update payload,
 * and the same array on session/new|load|resume responses).
 *
 * This is the one place that knows the configOptions shape. Entries are
 * `{id, name, category, type, currentValue, options:[{value,name}]}`; the
 * selectors are addressed by id (`model` / `reasoning_effort`) with
 * `category` as the fallback spelling. Returns undefined fields when the
 * array does not carry that selector, so callers can apply it unconditionally
 * without clobbering a caption the array does not speak to.
 */
export function parseConfigOptions(opts: unknown, snapshot?: SessionModelPatch): {
  modelId?: string
  modelName?: string
  reasoningEffort?: string
} {
  if (!Array.isArray(opts)) return {}
  const list = opts.filter(
    (o): o is Record<string, unknown> => o != null && typeof o === 'object' && !Array.isArray(o),
  )
  const find = (ids: string[], categories: string[]) =>
    list.find((o) => {
      const id = typeof o.id === 'string' ? o.id.toLowerCase() : ''
      const cat = typeof o.category === 'string' ? o.category.toLowerCase() : ''
      const type = typeof o.type === 'string' ? o.type.toLowerCase() : ''
      return (
        ids.includes(id) || categories.includes(cat) || categories.includes(type)
      )
    })
  // Last-resort fallback for a catalog that spells the id differently
  // (e.g. `model_selector`): substring, but only when no exact hit exists.
  const modelOpt =
    find(['model'], ['model']) ??
    list.find((o) => typeof o.id === 'string' && o.id.toLowerCase().includes('model'))
  const effortOpt = find(['reasoning_effort'], ['thought_level'])

  const out: { modelId?: string; modelName?: string; reasoningEffort?: string } = {}
  if (modelOpt && modelOpt.currentValue != null) {
    const cv = String(modelOpt.currentValue).trim()
    if (cv) {
      out.modelId = cv
      const options: unknown[] = Array.isArray(modelOpt.options) ? [...modelOpt.options] : []
      for (const option of options) {
        if (!option || typeof option !== 'object') continue
        if ('options' in option && Array.isArray(option.options)) options.push(...option.options)
        if ('value' in option && option.value === cv && 'name' in option && typeof option.name === 'string') {
          out.modelName = option.name.trim()
          break
        }
      }
      const saved = snapshot?.currentModelId === cv && snapshot.modelName
      out.modelName = out.modelName || saved || cv
    }
  }
  if (effortOpt && effortOpt.currentValue != null) {
    const cv = String(effortOpt.currentValue).trim()
    if (cv) out.reasoningEffort = cv
  }
  return out
}
