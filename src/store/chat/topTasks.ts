import { paneService } from '../paneScope'
import type { ActivityProcess } from '../../api/types/session.payloads.generated'
import type { ChatState } from './types'

export const TOP_TASK_POLL_MS = 10_000

/** 游离进程集合签名：只有集合变化才重新提示一次。 */
export function detachedSignature(tasks: ActivityProcess[]): string {
  return JSON.stringify(tasks.map(task => task.taskId).sort())
}

/**
 * Fold one probe result into the store.
 *
 * `runningProbeTaskIds` is raw data (every task the host's open-fd probe
 * still sees alive) and always tracks the probe: the history replay uses it
 * to drop the dangling "Task started" row of a task that has no completion,
 * which is exactly the row the top strip represents instead. It must not
 * follow the hint's dismissed state, or dismissing the hint would bring that
 * dangling row back.
 *
 * `detachedHintKey` is the set signature the hint was last *accounted for*
 * with — shown, or dismissed via dismissDetachedHint. Receiving the same set
 * again therefore leaves the hint as it is (a dismissed hint does not
 * reappear); any change, including the set emptying out, replaces it.
 */
export function applyDetachedProbe(
  get: () => Pick<ChatState, 'detachedTasks' | 'detachedHintKey' | 'runningProbeTaskIds'>,
  set: (patch: Pick<ChatState, 'detachedTasks' | 'detachedHintKey' | 'runningProbeTaskIds'>) => void,
  aliveIds: string[],
  tasks: ActivityProcess[],
): void {
  const sig = detachedSignature(tasks)
  const sameAlive = sameIdSet(aliveIds, get().runningProbeTaskIds)
  if (sig === get().detachedHintKey && sameAlive) return
  set({
    detachedTasks: sig === get().detachedHintKey ? get().detachedTasks : tasks,
    detachedHintKey: sig,
    runningProbeTaskIds: aliveIds,
  })
}

/** Order-insensitive id-set equality (both sides are deduped by the caller). */
function sameIdSet(a: string[], b: string[]): boolean {
  if (a.length !== b.length) return false
  const setB = new Set(b)
  return a.every((id) => setB.has(id))
}

/**
 * 是否还有值得继续轮询的活：本会话在跑的后台任务、游离进程提示，或
 * 回放/注册表补出来的在跑子代理。
 */
export function hasLiveRunningWork(
  s: Pick<ChatState, 'topTasks' | 'detachedTasks' | 'entries'>,
): boolean {
  if (s.topTasks.length > 0 || s.detachedTasks.length > 0) return true
  return s.entries.some(
    (e) => (e.kind === 'subagent' || e.kind === 'bg_task') && e.running === true,
  )
}

export const taskPollFor = paneService(() => {
  let topTaskTimer: ReturnType<typeof window.setInterval> | null = null

  function clearTopTaskTimer(): void {
    if (topTaskTimer != null) {
      window.clearInterval(topTaskTimer)
      topTaskTimer = null
    }
  }

  function setTopTaskTimer(id: ReturnType<typeof window.setInterval>): void {
    topTaskTimer = id
  }

  return { clearTopTaskTimer, setTopTaskTimer, get timer() { return topTaskTimer } }
})

export const { clearTopTaskTimer, setTopTaskTimer } = taskPollFor()
