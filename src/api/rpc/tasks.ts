import { SESSION_PATH } from '../types/session.generated'
import type { TransportCore } from '../transport'
import { assertRpcOk, postResult, readRpcJson, requireRpcObject } from './core'
import { newIdempotencyKey } from '../idempotency'

/** clientUi 通知模型用户终止了任务，teardown 用于静默清理。 */
export type TaskKillSource = 'clientUi' | 'teardown'

type TaskKillResult = {
  taskId: string
  outcome: 'killed' | 'already_exited' | 'not_found'
}

export type ActivityTask = {
  taskId: string
  sessionId: string
  command?: string
  description?: string
  running: boolean
  failed?: boolean
}

type TaskLog = {
  taskId: string
  command?: string
  description?: string
  output?: string
  outputFile?: string
  completed?: boolean
  running?: boolean
  pid?: number
  failed?: boolean
  truncated?: boolean
}

type ActivitySource<T = Record<string, unknown>> = {
  state: 'ok' | 'failed' | 'unsupported'
  complete: boolean
  at: number
  items: T[]
}
export type ActivitySnapshot = {
  sessionId: string
  runtimeId: string
  tasks?: ActivitySource<ActivityTask>
  subagents?: ActivitySource
  probe?: ActivitySource
  detached?: Record<string, unknown>[]
}

function requireSession(sessionId: string) {
  if (!sessionId?.trim()) throw new Error('需要 sessionId')
}

export const tasksRpc = {
  async sessionActivity(this: TransportCore, sessionId: string, runtimeId: string, cwd: string) {
    requireSession(sessionId)
    const result = await postResult(this, SESSION_PATH.Activity, { sessionId, runtimeId, cwd }, { timeoutMs: 8500 }) as ActivitySnapshot
    if (result?.sessionId !== sessionId || result.runtimeId !== runtimeId) throw new Error('会话活动归属不匹配')
    return result
  },

  async cancelSubagent(this: TransportCore, subagentId: string, sessionId: string, idempotencyKey?: string) {
    requireSession(sessionId)
    return postResult(this, SESSION_PATH.SubagentCancel, { subagentId, sessionId }, {
      idempotencyKey: idempotencyKey ?? newIdempotencyKey(),
    })
  },

  async killTask(
    this: TransportCore,
    taskId: string,
    sessionId: string,
    source?: TaskKillSource,
    idempotencyKey?: string,
  ): Promise<TaskKillResult['outcome']> {
    requireSession(sessionId)
    if (!taskId) throw new Error('需要 taskId')
    const result = await postResult(this, SESSION_PATH.TaskKill, { taskId, sessionId, source }, {
      idempotencyKey: idempotencyKey ?? newIdempotencyKey(),
    }) as TaskKillResult
    if (result?.taskId !== taskId) throw new Error('任务归属不匹配')
    const { outcome } = result
    if (outcome !== 'killed' && outcome !== 'already_exited' && outcome !== 'not_found') throw new Error('无效的任务终止结果')
    return outcome
  },

  async taskOutput(this: TransportCore, taskId: string, session: { sessionId: string; cwd?: string }): Promise<TaskLog> {
    requireSession(session.sessionId)
    if (!taskId) throw new Error('需要 taskId')
    const path = SESSION_PATH.TaskOutput
    const res = await this.fetch(this.url(path), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskId, sessionId: session.sessionId, cwd: session.cwd }),
    })
    const raw = await readRpcJson(res)
    assertRpcOk(res, raw, 'task output failed')
    const task = requireRpcObject(requireRpcObject(raw, path, res.status).task, path, res.status)
    if (task.taskId !== taskId || (task.sessionId !== undefined && task.sessionId !== session.sessionId)) {
      throw new Error('任务归属不匹配')
    }
    if (['command', 'description', 'output', 'outputFile'].some(k => task[k] !== undefined && typeof task[k] !== 'string') ||
        ['completed', 'running', 'failed', 'truncated'].some(k => task[k] !== undefined && typeof task[k] !== 'boolean') ||
        (task.pid !== undefined && !Number.isInteger(task.pid))) throw new Error('无效的任务日志')
    return task as TaskLog
  },
}
