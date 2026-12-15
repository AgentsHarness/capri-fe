import { transport } from '../../../api/client'
import type { ChatState, SetState } from '../types'
import { activityAccess, activityScope } from '../activity'
import { topTaskFrom } from '../tasks'
import { foldRunningSubagents } from '../subagentRegistry'

export function liveTaskActions(set: SetState, get: () => ChatState) {
  return {
  refreshTaskOutput: async (taskId, sessionId, cwd) => {
    sessionId ??= get().sessionId
    cwd ??= get().cwd
    if (!taskId || !sessionId || !cwd || sessionId !== get().sessionId || cwd !== get().cwd || !activityAccess(get()).output) return
    const scope = activityScope(get())
    try {
      const snap = await transport.taskOutput(
        taskId,
        { sessionId, cwd },
      )
      if (scope !== activityScope(get())) return
      // 快照必须在 await 之后取：用请求前的旧 entries 整体回写，会把等待
      // 期间新追加的行（agent 正在流式输出）直接顶掉。
      const s = get()
      const entryId = s.bgTaskIndex[taskId]
      // Live row target: update the scrollback entry (viewer renders it).
      if (entryId) {
        set({
          entries: s.entries.map((e) => {
            if (e.id !== entryId || e.kind !== 'bg_task') return e
            // Prefer the longer buffer so a partial list response never
            // clobbers monitor_event-accumulated output.
            const nextOut =
              snap.output != null && snap.output.length >= (e.output?.length ?? 0)
                ? snap.output
                : e.output
            return {
              ...e,
              output: nextOut,
              command: snap.command || e.command,
              outputFile: snap.outputFile || e.outputFile,
              ...(snap.completed && e.running
                ? {
                    running: false,
                    status: snap.failed ? 'failed' as const : 'completed' as const,
                    finishedAt: Date.now(),
                  }
                : {}),
            }
          }),
        })
      }
      // Task-view target: no entry exists (top strip / history replay) —
      // update the open viewer's task state so the log flows in.
      const vt = get().viewerTask
      if (vt && vt.taskId === taskId && (!vt.sessionId || vt.sessionId === sessionId) && (!vt.cwd || vt.cwd === cwd)) {
        const nextOut =
          snap.output != null && snap.output.length >= (vt.output?.length ?? 0)
            ? snap.output
            : vt.output
        set({
          viewerTask: {
            ...vt,
            command: snap.command || vt.command,
            outputFile: snap.outputFile || vt.outputFile,
            output: nextOut,
            running: s.activityFinished?.has(taskId) ? false : snap.running ?? (snap.completed ? false : vt.running),
            completed: s.activityFinished?.has(taskId) || snap.completed === true || vt.completed,
            failed: s.activityFinished?.has(taskId) ? vt.failed : snap.failed ?? vt.failed,
          },
        })
      }
    } catch {
      // 404 / offline — viewer still shows whatever we already accumulated.
    }
  },

  /** Fold a session activity snapshot into the active view. */
  syncLiveTasks: (targetSessionId, tasks) => {
    if (targetSessionId !== get().sessionId) return
    // Empty list is not authoritative (parse race / session still
    // focusing). Never use absence to settle running rows — that caused
    // a flash: history shows ⠋N, then sync marks everything completed.
    if (tasks.length === 0) return

    const s = get()
    let entries = s.entries
    let topTasks = s.topTasks
    let changed = false

    // Upsert only: keep live scrollback rows fresh; route registry-known
    // running tasks with no scrollback row to the TOP STRIP — the strip is
    // the single place for the running state (replay skips started rows, so
    // no scrollback row exists for them). The registry is the strip's ONLY
    // source: a task listed here is one this agent process can kill. Do NOT
    // complete tasks merely because they are missing from this response —
    // wait for task_completed SSE.
    for (const snap of tasks) {
      if (snap?.sessionId !== targetSessionId || typeof snap.taskId !== 'string' || !snap.taskId ||
          typeof snap.running !== 'boolean' || (snap.failed !== undefined && typeof snap.failed !== 'boolean') ||
          (snap.command !== undefined && typeof snap.command !== 'string') ||
          (snap.description !== undefined && typeof snap.description !== 'string') || s.activityFinished?.has(snap.taskId)) continue
      const existingId = s.bgTaskIndex[snap.taskId]
      const title =
        snap.description ||
        snap.command ||
        `Task ${snap.taskId.slice(0, 8)}`

      const isRunningBg = snap.running && !snap.failed

      // A top-strip task the agent's registry knows: it STAYS in the strip
      // while running — no strip→scrollback move (the running state only
      // lives at the top). Completed entries or tasks no longer running
      // just drop from the strip; the completion settles the rows.
      if (topTasks.some((t) => t.taskId === snap.taskId)) {
        if (!isRunningBg) {
          topTasks = topTasks.filter((t) => t.taskId !== snap.taskId)
          changed = true
        }
        continue
      }
      if (!existingId) {
        // History never saw task_backgrounded (page boundary / dropped
        // SSE during historyLoading). A still-running background task goes to the
        // TOP STRIP, not an invented scrollback row; fully completed
        // ghosts and foreground commands are skipped.
        if (!isRunningBg) continue
        const row = topTaskFrom({
          taskId: snap.taskId,
          description: snap.description,
          command: snap.command,
          // 注册表快照无 kind 字段：monitor 只能按遗留前缀识别
          // （与 handleTaskBackgrounded 同款判定）。
          isMonitor: snap.command?.startsWith('[monitor] ') ? true : undefined,
        })
        if (row) {
          topTasks = [...topTasks, row]
          changed = true
        }
        continue
      }
      entries = entries.map((e) => {
        if (e.id !== existingId || e.kind !== 'bg_task') return e
        const finished = !isRunningBg && e.running
        if (!finished && (!snap.command || snap.command === e.command)) return e
        changed = true
        return {
          ...e,
          title: e.title || title,
          command: snap.command || e.command,
          ...(finished ? {
            status: snap.failed ? 'failed' as const : 'completed' as const,
            running: false,
            finishedAt: e.finishedAt ?? Date.now(),
          } : {}),
        }
      })
    }

    if (changed) {
      const active = new Set(topTasks.map(task => task.taskId))
      entries = entries.filter(e => e.kind !== 'bg_task' || e.running || e.status !== 'started' || !e.taskId || !active.has(e.taskId))
      set({ entries, topTasks })
    }
  },

  applyRunningSubagents: (rows) => {
    if (rows.length === 0) return
    const state = get()
    const ended = new Set(state.entries.flatMap(entry =>
      entry.kind === 'subagent' && !entry.running ? [entry.subagentId] : []))
    const patch = foldRunningSubagents(get, rows.filter(row => !ended.has(row.subagentId)), Date.now())
    if (patch) set(patch)
  },
  } satisfies Partial<ChatState>
}
