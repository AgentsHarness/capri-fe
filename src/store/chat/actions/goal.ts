import { paneOf } from '../../paneScope'
import { toastFor } from '../../toast'
import { sessionExtension, currentExtension } from '../extensions'
import { commandAccess } from '../commandAccess'
import type { ChatState, SetState } from '../types'

export function goalActions(set: SetState, get: () => ChatState) {
  const { transport } = paneOf(get)
  const { pushToast } = toastFor(get)
  let sequence = 0
  async function update(action: 'status' | 'set' | 'pause' | 'resume' | 'clear', objective = '', budget?: number) {
    const state = get()
    const write = action !== 'status'
    if (!sessionExtension(state, 'host.goal', write) || !state.sessionId) {
      set({ statusText: '当前会话未授权此目标操作' })
      pushToast('当前会话未授权此目标操作')
      return
    }
    if ((action === 'set' || action === 'resume') && !commandAccess(state).idle) {
      set({ statusText: '请在当前回合结束后启动目标' })
      pushToast('请在当前回合结束后启动目标')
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
  } satisfies Partial<ChatState>
}
