import { SESSION_PATH } from '../types/session.generated'
import {
  TaskKillOutcomeValues,
  type Activity, type ActivityRequest, type Target, type TaskKillResult, type TaskKillSource, type TaskLog,
} from '../types/session.payloads.generated'
import type { TransportCore } from '../transport'
import { assertRpcOk, postResult, readRpcJson, requireRpcObject } from './core'
import { newIdempotencyKey } from '../idempotency'

export type { Activity as ActivitySnapshot, ActivityTask, TaskKillSource } from '../types/session.payloads.generated'

function requireSession(sessionId: string) {
  if (!sessionId?.trim()) throw new Error('需要 sessionId')
}

export const tasksRpc = {
  async sessionActivity(this: TransportCore, sessionId: string, runtimeId: string, cwd: string) {
    requireSession(sessionId)
    const body: ActivityRequest = { sessionId, runtimeId, cwd }
    const result = await postResult(this, SESSION_PATH.Activity, body, { timeoutMs: 8500 }) as Activity
    if (result?.sessionId !== sessionId || result.runtimeId !== runtimeId) throw new Error('会话活动归属不匹配')
    return result
  },

  async terminalBackground(this: TransportCore, terminalId: string, sessionId: string, idempotencyKey?: string): Promise<void> {
    requireSession(sessionId)
    if (!terminalId?.trim()) throw new Error('需要 terminalId')
    const res = await this.fetch(this.url(SESSION_PATH.TerminalBackground), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ terminalId, sessionId } satisfies ActivityRequest),
    }, { idempotencyKey: idempotencyKey ?? newIdempotencyKey() })
    const data = await res.json()
    if (!res.ok || data?.ok !== true) {
      throw new Error(data?.error || `terminal background failed (${res.status})`)
    }
  },

  async cancelSubagent(this: TransportCore, subagentId: string, sessionId: string, idempotencyKey?: string) {
    requireSession(sessionId)
    return postResult(this, SESSION_PATH.SubagentCancel, { subagentId, sessionId } satisfies ActivityRequest, {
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
    const result = await postResult(this, SESSION_PATH.TaskKill, { taskId, sessionId, source } satisfies ActivityRequest, {
      idempotencyKey: idempotencyKey ?? newIdempotencyKey(),
    }) as TaskKillResult
    if (result?.taskId !== taskId) throw new Error('任务归属不匹配')
    const { outcome } = result
    if (!TaskKillOutcomeValues.includes(outcome)) throw new Error('无效的任务终止结果')
    return outcome
  },

  async taskOutput(this: TransportCore, taskId: string, session: Target): Promise<TaskLog> {
    requireSession(session.sessionId)
    if (!taskId) throw new Error('需要 taskId')
    const path = SESSION_PATH.TaskOutput
    const res = await this.fetch(this.url(path), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskId, sessionId: session.sessionId, cwd: session.cwd } satisfies ActivityRequest),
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
