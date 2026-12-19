import { paneOf } from '../../paneScope'
import { workspaceScope } from '../workspace'
import { queueFor } from '../../promptQueue'
import { uiFor } from '../../ui'
import type { ChatState, SetState } from '../types'
import { appendEntry } from '../entries'
import { blockGuestWrite } from '../guestMode'

export function cancelActions(set: SetState, get: () => ChatState) {
  const { transport } = paneOf(get)
  const { useUiStore } = uiFor(get)
  const { usePromptQueue } = queueFor(get)
  return {
  cancel: async () => {
    const { sessionId } = get()
    if (blockGuestWrite(get()) || !sessionId) return
    await transport.cancel({ cancelSubagents: false }, sessionId)
  },

  /**
   * Cancel the running turn (panel options 1 / 3 / 4, Ctrl+C, and the
   * saved-preference fast path). Always cancels the turn; `cancelSubagents`
   * additionally cancels every running subagent ("Stop running" / "Always
   * stop"); `stopTasks` (legacy) kills running bg_tasks too; `clearQueue`
   * empties the composer's send queue. The panel closes either way.
   */
  cancelTurn: async (opts) => {
    const { sessionId } = get()
    if (blockGuestWrite(get()) || !sessionId) return
    const scope = workspaceScope(get())
    useUiStore.getState().setCancelPanelOpen(false)
    // TUI turn_status.rs: (TurnCancelling | CommandCancelling, _) →
    // "Cancelling…" in accent_error — shown until the host's `done`
    // / `cancelled` event seals the turn.
    set({ phaseText: 'Cancelling…' })
    try {
      // Always send the flag explicitly: absent ⇒ agent default TRUE
      // (stops every running subagent), which would contradict the
      // "subagents keep running" semantics of the plain cancel path
      // (Ctrl+C / "Always continue" preference / send-now).
      await transport.cancel({ cancelSubagents: opts?.cancelSubagents === true }, sessionId)
    } catch (e) {
      if (workspaceScope(get()) !== scope) return
      appendEntry(set, {
        kind: 'error',
        text: `取消失败: ${e instanceof Error ? e.message : String(e)}`,
      })
    }
    if (workspaceScope(get()) !== scope) return
    if (opts?.stopTasks) {
      // Bulk stop-all is the agent's `teardown` case (TUI dashboard stop-all
      // sends it too): one turn-cancel must not stack up a "killed by the
      // user" wake per task.
      const s = get()
      for (const e of s.entries) {
        if (e.kind === 'bg_task' && e.running && e.taskId) {
          void get().killTask(e.taskId, { notifyAgent: false })
        } else if (e.kind === 'subagent' && e.running && e.subagentId) {
          void get().cancelSubagent(e.subagentId)
        }
      }
      // Restored top-strip tasks are running by definition (host probe).
      for (const t of s.topTasks) {
        if (t.taskId) void get().killTask(t.taskId, { notifyAgent: false })
      }
    } else if (opts?.cancelSubagents) {
      const s = get()
      for (const e of s.entries) {
        if (e.kind === 'subagent' && e.running && e.subagentId) {
          void get().cancelSubagent(e.subagentId)
        }
      }
    }
    if (opts?.clearQueue) usePromptQueue.getState().clear()
  },

  /**
   * Shift+Tab mode cycle (TUI modes.rs): Normal → Plan → Auto →
   * Always-approve → Normal. Two dimensions — plan ∈ {off,on} × perm ∈
   * {ask,auto,always}: plan lives ONLY in the second slot; the plan·auto /
   * plan·always overlays exist only via /auto & /always while in plan mode
   * (Shift+Tab from an overlay leaves plan and advances the permission).
   * Each arm paints the banner AND the composer chip immediately
   * (TUI notices.rs + local flags), then persists to the host. Waiting
   * for setMode before set() made Shift+Tab feel lagged once the
   * always-approve chip was visible — the banner flipped, the chip didn't.
   */
  } satisfies Partial<ChatState>
}
