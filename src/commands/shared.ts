import type { ContentBlock, ModelOption, ReasoningEffortOption } from '../api/types'
import { useChatStore } from '../store/chat'
import { activeModel } from '../store/chat/modelCatalog'
import { turnIsLive } from '../store/chat/turnStatus'
import { usePromptQueue } from '../store/promptQueue'
import type { SlashArgItem } from './registry'
import { resolveEffort } from '../lib/modelEffort'

export function err(text: string) {
  useChatStore.getState().appendLocalEntry({ kind: 'error', text })
}
export function note(text: string) {
  useChatStore.getState().appendLocalEntry({ kind: 'session_event', text })
}

export function sendPrompt(text: string, blocks?: ContentBlock[]) {
  const st = useChatStore.getState()
  if (turnIsLive(st)) {
    // Tag with the active session so the queue never drains into another.
    usePromptQueue.getState().enqueue(
      {
        text,
        blocks: blocks && blocks.length > 0 ? blocks : [{ type: 'text', text }],
      },
      st.sessionId ?? '',
    )
    return
  }
  if (blocks && blocks.length > 0) void st.send(text, blocks)
  else void st.send(text)
}

export function currentModel(): ModelOption | undefined {
  return activeModel(useChatStore.getState())
}

/**
 * Effort rows of one model (TUI `reasoning_effort_options` +
 * `build_effort_arg_items`): `insertText` is the canonical wire value and
 * `(active)` only marks the model the session is actually on. `prefix`
 * re-anchors a chained phase (`/model <name> <level>` replaces the whole
 * args string, so every row carries the part already typed).
 */
export function effortItems(model: ModelOption | undefined, prefix = ''): SlashArgItem[] {
  const st = useChatStore.getState()
  const options: ReasoningEffortOption[] = model?.reasoningEfforts ?? []
  const selected = model?.modelId === currentModel()?.modelId && resolveEffort(options, st.reasoningEffort)
  return options.map((e) => {
    const value = e.value || e.id
    const active = selected === e
    return {
      display: `${e.label || value}${active ? ' (active)' : ''}`,
      matchText: `${prefix}${value} ${e.id} ${e.label ?? ''}`.trim(),
      insertText: `${prefix}${value}`,
      description: e.default ? '默认档' : '',
    }
  })
}

/**
 * Parse a `/goal --budget` token amount: bare number, or K/M suffix
 * (case-insensitive: "500k" = 500_000, "2M" = 2_000_000). Returns
 * undefined when the amount is not a finite non-negative number.
 */
export function parseBudgetTokens(raw: string): number | undefined {
  const m = raw.trim().match(/^([\d.]+)([kKmM])?$/)
  if (!m) return undefined
  const n = Number(m[1])
  if (!Number.isFinite(n) || n < 0) return undefined
  const mult = m[2] ? (m[2].toLowerCase() === 'k' ? 1_000 : 1_000_000) : 1
  return Math.round(n * mult)
}
