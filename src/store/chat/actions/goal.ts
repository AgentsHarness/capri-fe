import { sessionExtension, currentExtension } from '../extensions'
import { commandAccess } from '../commandAccess'
import { transport } from '../../../api/client'
import type { ChatState, SetState } from '../types'
import { sendControlPrompt } from '../control'

export function goalActions(set: SetState, get: () => ChatState) {
  let sequence = 0
  async function update(action: 'status' | 'set' | 'pause' | 'resume' | 'clear', objective = '', budget?: number) {
    const state = get()
    const write = action !== 'status'
    if (!sessionExtension(state, 'host.goal', write) || !state.sessionId) {
      set({ statusText: '当前会话未授权此目标操作' })
      return
    }
    if ((action === 'set' || action === 'resume') && !commandAccess(state).idle) {
      set({ statusText: '请在当前回合结束后启动目标' })
      return
    }
    if (action === 'set' && (!objective.trim() || (budget != null && (!Number.isSafeInteger(budget) || budget <= 0)))) {
      set({ statusText: '请填写目标描述和有效的 token 预算' })
      return
    }
    const current = currentExtension(get, 'host.goal', write)
    const id = state.sessionId
    const request = ++sequence
    try {
      const data = action === 'set' ? await transport.goalSet(objective.trim(), budget, id)
        : await transport[({ pause: 'goalPause', resume: 'goalResume', clear: 'goalClear', status: 'goalStatus' } as const)[action]](id)
      if (!current() || sequence !== request || get().goalReceivedAt !== state.goalReceivedAt) return
      const goal = data.goal?.status === 'cleared' ? undefined : data.goal ?? undefined
      set({ goalState: goal, goalReceivedAt: Date.now(), statusText: goal ? `目标状态：${String(goal.status)}` : '暂无进行中的目标' })
    } catch (e) {
      if (!current() || sequence !== request) return
      if (write) await update('status')
      if (current()) set({ statusText: `目标操作未确认，请核对当前状态。${e instanceof Error ? e.message : e}` })
    }
  }
  return {
  goalSet: (objective, budget) => update('set', objective, budget),
  goalStatus: () => update('status'),
  goalPause: () => update('pause'),
  goalResume: () => update('resume'),
  goalClear: () => update('clear'),

  /**
   * Workflow pause/resume/stop — same protocol gap as goals: no wire
   * method exists for workflow control, so the instruction goes through
   * the prompt path. Before sending, the row is optimistically updated
   * to the target status with a pendingControl marker; the next
   * workflow_updated for this run corrects both (the event is
   * authoritative).
   */
  workflowControl: (runId, action) => {
    const st = get()
    if (!sessionExtension(st, 'grok.workflows', true) || !commandAccess(st).prompt) return
    const run = st.workflowRuns[runId]
    if (!run) return
    const verb = action === 'pause' ? '暂停' : action === 'resume' ? '恢复' : '停止'
    const targetStatus =
      action === 'pause' ? 'paused' : action === 'resume' ? 'running' : 'cancelled'
    set({
      workflowRuns: {
        ...st.workflowRuns,
        [runId]: { ...run, status: targetStatus, pendingControl: action },
      },
    })
    sendControlPrompt(
      get,
      set,
      `请${verb}工作流 ${run.name}（用 workflow 工具的 ${action}）`,
      `工作流「${run.name}」${verb}指令已发送（等待 workflow_updated 校正）`,
    )
  },

  /**
   * "Save script" — local-only: copies the run's script payload (when
   * the workflow_updated event carried one) to the clipboard and reports
   * a summary on the status line. No wire round-trip; runs without a
   * script payload just report it as unavailable.
   */
  saveWorkflowScript: async (runId) => {
    const run = get().workflowRuns[runId]
    if (!run) return
    const script = run.script ?? ''
    if (!script.trim()) {
      set({
        statusText: `工作流「${run.name}」脚本不可用（workflow_updated 未携带 script 字段）`,
      })
      return
    }
    try {
      await navigator.clipboard.writeText(script)
      set({
        statusText: `已复制「${run.name}」脚本到剪贴板（${script.length} 字符）`,
      })
    } catch (e) {
      set({
        statusText: `复制失败: ${e instanceof Error ? e.message : String(e)}`,
      })
    }
  },
  } satisfies Partial<ChatState>
}
