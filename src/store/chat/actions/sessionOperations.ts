import { paneOf } from '../../paneScope'
import type { TaskKillSource } from '../../../api/types/session.payloads.generated'
import { usePins } from '../../historyPins'
import { toastFor } from '../../toast'
import { activityAccess, activityScope } from '../activity'
import { pruneSessionLists } from '../archiveMask'
import { captureAsyncScope, isAsyncScopeCurrent } from '../globals'
import { nid } from '../ids'
import { modesFor } from '../modePersist'
import { canDeleteSessionDirectly, runtimeOf } from '../runtimes'
import { settleUntrackedTask, TASK_KILL_STATUS_TEXT } from '../tasks'
import type { ChatState, SetState } from '../types'

export function sessionOperations(set: SetState, get: () => ChatState) {
  const { transport } = paneOf(get)
  const { pushToast } = toastFor(get)
  const { clearPlanMode } = modesFor(get)
  return {
    renameSession: async (title) => {
      const scope = captureAsyncScope(get, get().sessionId)
      if (!scope.sessionId) return
      try {
        await transport.renameSession(title, scope.sessionId)
        if (!isAsyncScopeCurrent(get, scope)) return
        set((s) => ({
          sessionTitle: title,
          statusText: `已重命名为「${title}」`,
          sessions: s.sessions.map((row) =>
            row.sessionId === scope.sessionId ? { ...row, title } : row,
          ),
          workspaces: s.workspaces.map((group) =>
            group.sessions.some((row) => row.sessionId === scope.sessionId)
              ? {
                  ...group,
                  sessions: group.sessions.map((row) =>
                    row.sessionId === scope.sessionId ? { ...row, title } : row,
                  ),
                }
              : group,
          ),
        }))
        void get().refreshSessionLists(1, { immediate: true })
      } catch (e) {
        if (!isAsyncScopeCurrent(get, scope)) return
        const msg = e instanceof Error ? e.message : String(e)
        set({
          entries: [...get().entries, { id: nid(), kind: 'error', text: `重命名失败: ${msg}` }],
        })
      }
    },

    cancelSubagent: async (subagentId) => {
      const state = get()
      if (!state.sessionId || !activityAccess(state).cancel) return
      const scope = activityScope(get())
      try {
        await transport.cancelSubagent(subagentId, state.sessionId)
        const current = get()
        if (scope !== activityScope(current) || Object.hasOwn(current.pendingSubagentFinishes, subagentId)) return
        if (current.entries.some(entry => entry.kind === 'subagent' && entry.subagentId === subagentId && entry.running)) {
          set({ phaseText: '正在取消子代理…' })
        }
      } catch (e) {
        if (scope !== activityScope(get())) return
        if (get().cwd) void get().refreshRunningTasks(get().sessionId!, get().cwd!)
        const msg = e instanceof Error ? e.message : String(e)
        set({
          entries: [...get().entries, { id: nid(), kind: 'error', text: `取消子代理失败: ${msg}` }],
        })
      }
    },

    killTask: async (taskId, opts) => {
      const state = get()
      if (!state.sessionId || !activityAccess(state).kill) return
      const scope = activityScope(get())
      // notifyAgent 决定 wire 上的 source：false → teardown（agent 收尾时不再
      // 为这条任务唤醒模型）；其余一律 clientUi，与 agent 自己的缺省一致。
      const source: TaskKillSource = opts?.notifyAgent === false ? 'teardown' : 'clientUi'
      try {
        // 结果必须读 outcome：agent 把 not_found 包在成功响应里返回，
        // 只看 HTTP ok 会把"这个进程里没有这条任务"演成"正在终止"。
        const outcome = await transport.killTask(taskId, state.sessionId, source)
        if (scope !== activityScope(get())) return
        if (outcome === 'killed') {
          // task_completed 紧随其后，由它把行结算掉；phaseText 只在回合
          // 运行时可见，所以这里同时给一条 toast。
          if (!get().activityFinished?.has(taskId)) set({ phaseText: TASK_KILL_STATUS_TEXT })
          pushToast(
            source === 'teardown'
              ? '已请求静默终止后台任务（不通知 agent）'
              : '已请求终止后台任务',
            { type: 'success' },
          )
          return
        }
        // 已退出或不归当前运行时持有的任务都不会再收到完成事件。
        settleUntrackedTask(get, set, taskId)
        if (outcome === 'already_exited') {
          pushToast('该任务已退出', { type: 'info' })
        } else {
          pushToast('该任务不属于当前进程，无法在此终止', { type: 'warning' })
        }
      } catch (e) {
        if (scope !== activityScope(get())) return
        if (get().cwd) void get().refreshRunningTasks(get().sessionId!, get().cwd!)
        const msg = e instanceof Error ? e.message : String(e)
        set({
          entries: [...get().entries, { id: nid(), kind: 'error', text: `终止任务失败: ${msg}` }],
        })
      }
    },

    deleteSession: async (sessionId, cwd) => {
      const state = get()
      if (!canDeleteSessionDirectly(state, sessionId)) return
      const runtimeId = runtimeOf(sessionId, state)
      // Capture the verdict BEFORE the delete request: sessionDelete can
      // take a while (worktree cleanup etc.), and the user may switch to
      // that session mid-request — the auto-fallback decision must reflect
      // the session's identity when the delete was issued, not after the
      // await (otherwise a historical delete could spuriously end the
      // newly-focused session and create a fresh one).
      const isCurrent = sessionId === state.sessionId
      try {
        if (!cwd) return
        await transport.changeArchive({ action: 'deleteDirect', runtimeId, sessionId, cwd })
        if (get().hostId !== state.hostId) return
        usePins.getState().removeSessionPrefs(sessionId)
        get().clearCompletedNotice?.(sessionId)
        clearPlanMode(sessionId)
        set({ statusText: `已删除会话 ${sessionId.slice(0, 8)}` })
        // Deleting the ACTIVE session lands in the EMPTY state (no
        // auto-new): reset all session-scoped state and drop the anchor.
        // The host clears its active-session pointer on the same delete,
        // so the next prompt without a sessionId creates a fresh session
        // there. Historical deletes just refresh the list.
        // resetToEmpty bumps sessionSwitchGen — run it BEFORE the list
        // refreshes: both capture an async scope keyed on that generation,
        // and a bump after dispatch makes isAsyncScopeCurrent drop the
        // fresh lists (the sidebar kept showing the deleted session until
        // an unrelated refresh).
        if (isCurrent && get().sessionId === sessionId) get().resetToEmpty()
        set(s => pruneSessionLists(s.sessions, s.workspaces, sessionId))
        void get().refreshSessionLists()
      } catch (e) {
        if (get().hostId !== state.hostId) return
        const msg = e instanceof Error ? e.message : String(e)
        pushToast(`永久删除失败：${msg}`, { type: 'error' })
      }
    },
  } satisfies Partial<ChatState>
}
