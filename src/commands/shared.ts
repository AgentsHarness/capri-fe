import { paneService } from '../store/paneScope'
import type { ContentBlock, ModelOption, ReasoningEffortOption } from '../api/types'
import { chatFor } from '../store/chat/store'
import { activeModel } from '../store/chat/modelCatalog'
import { turnIsLive } from '../store/chat/turnStatus'
import type { ChatState } from '../store/chat/types'
import { workspaceScope } from '../store/chat/workspace'
import { queueFor } from '../store/promptQueue'
import { toastFor, type ToastType } from '../store/toast'
import { uiFor } from '../store/ui'
import type { SlashArgItem } from './registry'
import { resolveEffort } from '../lib/modelEffort'

// Native <dialog>.showModal() moves focus to its first button (Cancel) synchronously.
// If opened inside an Enter keydown handler, a trailing keypress/char event from
// the same keystroke can immediately click Cancel, and a trailing char('\r') can
// also insert a stray newline into a just-cleared textarea. Deferring modal
// confirmation until after keyup('Enter') avoids both races.
let enterSubmitting = false
let enterReleaseTimer: number | undefined
let pendingAfterEnter: Array<() => void> = []

function finishEnterSubmit() {
  if (!enterSubmitting && pendingAfterEnter.length === 0) return
  enterSubmitting = false
  if (enterReleaseTimer !== undefined) {
    window.clearTimeout(enterReleaseTimer)
    enterReleaseTimer = undefined
  }
  window.removeEventListener('keyup', onEnterKeyUp, true)
  window.removeEventListener('blur', onEnterBlur, true)
  const queue = pendingAfterEnter
  pendingAfterEnter = []
  if (queue.length > 0) {
    window.setTimeout(() => {
      for (const fn of queue) fn()
    }, 0)
  }
}

function onEnterKeyUp(e: KeyboardEvent) {
  if (e.key === 'Enter') finishEnterSubmit()
}

function onEnterBlur() {
  finishEnterSubmit()
}

export function markEnterKeySubmit(): void {
  if (typeof window === 'undefined') return
  enterSubmitting = true
  window.removeEventListener('keyup', onEnterKeyUp, true)
  window.removeEventListener('blur', onEnterBlur, true)
  window.addEventListener('keyup', onEnterKeyUp, true)
  window.addEventListener('blur', onEnterBlur, true)
  if (enterReleaseTimer !== undefined) window.clearTimeout(enterReleaseTimer)
  enterReleaseTimer = window.setTimeout(finishEnterSubmit, 120)
}

export function clearEnterKeySubmit(): void {
  if (!enterSubmitting) return
  finishEnterSubmit()
}

export function isEnterKeySubmitting(): boolean {
  return enterSubmitting
}

export function hasPendingEnterAction(): boolean {
  return pendingAfterEnter.length > 0
}

export function afterEnterSubmit(fn: () => void): void {
  if (!enterSubmitting || typeof window === 'undefined') {
    fn()
    return
  }
  pendingAfterEnter.push(fn)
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

export const sharedFor = paneService((pane) => {
  const { useChatStore } = chatFor(pane)
  const { usePromptQueue } = queueFor(pane)
  const { pushToast } = toastFor(pane)
  const { useUiStore } = uiFor(pane)

  /**
   * Effort rows of one model (TUI `reasoning_effort_options` +
   * `build_effort_arg_items`): `insertText` is the canonical wire value and
   * `(active)` only marks the model the session is actually on. `prefix`
   * re-anchors a chained phase (`/model <name> <level>` replaces the whole
   * args string, so every row carries the part already typed).
   */
  function effortItems(model: ModelOption | undefined, prefix = ''): SlashArgItem[] {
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

  function err(text: string) {
    useChatStore.getState().appendLocalEntry({ kind: 'error', text })
  }
  function note(text: string) {
    useChatStore.getState().appendLocalEntry({ kind: 'session_event', text })
  }
  function notify(text: string, type?: ToastType) {
    useChatStore.setState({ statusText: text })
    pushToast(text, type ? { type } : undefined)
  }
  function openSessionAction(
    action: 'delete' | 'rename',
    scope: string,
    title: string,
    guard: (state: ChatState) => boolean,
  ) {
    afterEnterSubmit(() => {
      const now = useChatStore.getState()
      if (workspaceScope(now) === scope && guard(now)) {
        useUiStore.getState().openOverlay({ kind: 'session-action', action, scope, title })
      }
    })
  }

  function sendPrompt(text: string, blocks?: ContentBlock[]) {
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

  function currentModel(): ModelOption | undefined {
    return activeModel(useChatStore.getState())
  }

  return { err, note, notify, openSessionAction, sendPrompt, currentModel, effortItems }
})

export const { err, note, notify, openSessionAction, sendPrompt, currentModel, effortItems } = sharedFor()
