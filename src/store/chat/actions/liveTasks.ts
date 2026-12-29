import { paneOf } from '../../paneScope'
import type { ActivityTask, TaskLog } from '../../../api/types/session.payloads.generated'
import type { ChatState, SetState } from '../types'
import { activityAccess, activityScope } from '../activity'
import { currentRuntime } from '../runtimes'
import { handleTaskCompleted, taskTerminalPatch, topTaskFrom } from '../tasks'
import { foldRunningSubagents } from '../subagentRegistry'

// A short log snapshot must not truncate output already received from live events.
function logFields(snap: TaskLog, current: Pick<TaskLog, 'output' | 'command' | 'outputFile'>) {
  return {
    output: snap.output != null && snap.output.length >= (current.output?.length ?? 0) ? snap.output : current.output,
    command: snap.command || current.command,
    outputFile: snap.outputFile || current.outputFile,
  }
}

export function liveTaskActions(set: SetState, get: () => ChatState) {
  const { transport } = paneOf(get)
  return {
    refreshTaskOutput: async (taskId, sessionId, cwd) => {
      const current = get()
      sessionId ??= current.sessionId
      cwd ??= current.cwd
      if (!taskId || !sessionId || !cwd || sessionId !== current.sessionId || cwd !== current.cwd || !activityAccess(current).output) return
      // Live-only task registries drop exited terminals and send their final output in task_completed.
      if (current.activityFinished?.has(taskId) && currentRuntime(current)?.capabilities.taskOutputLiveOnly === true) return
      const scope = activityScope(current)
      try {
        const snap = await transport.taskOutput(taskId, { sessionId, cwd })
        const state = get()
        if (scope !== activityScope(state) || !activityAccess(state).output) return
        const patch: Partial<ChatState> = {}
        if (snap.completed && !state.activityFinished?.has(taskId)) {
          Object.assign(patch, taskTerminalPatch(state, new Set(state.activityFinished).add(taskId), snap.failed))
          patch.topTasks = state.topTasks.filter(task => task.taskId !== taskId)
        }
        const entryId = state.bgTaskIndex[taskId]
        if (entryId) {
          patch.entries = state.entries.map(entry => {
            if (entry.id !== entryId || entry.kind !== 'bg_task') return entry
            return {
              ...entry,
              ...logFields(snap, entry),
              ...(snap.completed && entry.running ? {
                running: false,
                status: snap.failed ? 'failed' as const : 'completed' as const,
                finishedAt: Date.now(),
              } : {}),
            }
          })
        }
        const viewer = state.viewerTask
        if (viewer?.taskId === taskId && (!viewer.sessionId || viewer.sessionId === sessionId) && (!viewer.cwd || viewer.cwd === cwd)) {
          const done = state.activityFinished?.has(taskId) || viewer.completed
          patch.viewerTask = {
            ...viewer,
            ...logFields(snap, viewer),
            running: done || snap.completed ? false : snap.running ?? viewer.running,
            completed: done || snap.completed,
            failed: done ? viewer.failed ?? snap.failed : snap.failed ?? viewer.failed,
            truncated: snap.truncated,
          }
        }
        if (Object.keys(patch).length) set(patch)
      } catch {
        // Offline and missing logs leave the accumulated text available.
      }
    },

    // The registry adds live rows and reports explicit terminals. Even a
    // complete empty registry cannot prove that a previously seen task exited.
    syncLiveTasks: (targetSessionId, tasks) => {
      if (targetSessionId !== get().sessionId || !tasks.length) return
      for (const task of tasks) {
        if (task.toolCallId && task.sessionId === targetSessionId && (!task.running || task.failed) &&
            !get().activityFinished?.has(task.taskId)) {
          handleTaskCompleted(get, set, task)
        }
      }
      const state = get()
      const finished = new Set(state.activityFinished)
      const top = new Map(state.topTasks.map(task => [task.taskId, task]))
      const registered = new Map<string, ActivityTask>()
      let changed = false
      for (const task of tasks) {
        const id = task.taskId
        if (task.sessionId !== targetSessionId || finished.has(id)) continue
        registered.set(id, task)
        if (!task.running || task.failed) {
          finished.add(id)
          top.delete(id)
          changed = true
        } else if (!Object.hasOwn(state.bgTaskIndex, id) && !top.has(id)) {
          const row = topTaskFrom(task)
          if (row) {
            top.set(id, row)
            changed = true
          }
        }
      }
      const entries = state.entries.map(entry => {
        if (entry.kind !== 'bg_task' || !entry.running || !entry.taskId) return entry
        const task = registered.get(entry.taskId)
        if (!task || (!finished.has(entry.taskId) && (!task.command || task.command === entry.command))) return entry
        changed = true
        return {
          ...entry,
          command: task.command || entry.command,
          ...(finished.has(entry.taskId) ? {
            status: task.failed ? 'failed' as const : 'completed' as const,
            running: false,
            finishedAt: entry.finishedAt ?? Date.now(),
          } : {}),
        }
      })
      if (!changed) return
      const viewer = state.viewerTask
      set({
        ...taskTerminalPatch(state, finished, viewer && registered.get(viewer.taskId)?.failed),
        entries: entries.filter(e => e.kind !== 'bg_task' || e.running || e.status !== 'started' || !e.taskId || !top.has(e.taskId)),
        topTasks: [...top.values()],
      })
    },

    applyRunningSubagents: (rows) => {
      if (rows.length === 0) return
      const ended = new Set(get().entries.flatMap(entry =>
        entry.kind === 'subagent' && !entry.running ? [entry.subagentId] : []))
      const patch = foldRunningSubagents(get, rows.filter(row => !ended.has(row.subagentId)), Date.now())
      if (patch) set(patch)
    },
  } satisfies Partial<ChatState>
}
