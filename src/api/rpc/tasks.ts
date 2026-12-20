import { SESSION_PATH } from '../types/session.generated'
import {
  ActivityStateValues, TaskKillOutcomeValues,
  type Activity, type ActivityProcess, type ActivityRequest, type ActivitySource, type ActivitySubagent,
  type ActivityTask, type Target, type TaskKillResult, type TaskKillSource, type TaskLog,
} from '../types/session.payloads.generated'
import type { TransportCore } from '../transport'
import type { ContentBlock } from '../types/core'
import { assertRpcOk, isJsonObject, postResult, readRpcJson, requireRpcObject } from './core'
import { newIdempotencyKey } from '../idempotency'

function requireSession(sessionId: string) {
  if (!sessionId?.trim()) throw new Error('需要 sessionId')
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && !!value.trim()
}

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

// A malformed source cannot invalidate independent registry/probe reads. A
// rejected row makes that source partial and invalidates negative evidence.
function activitySource<T>(
  raw: unknown,
  decode: (row: Record<string, unknown>) => T | undefined,
): ActivitySource<T> {
  const source = isJsonObject(raw) ? raw : {}
  const state = ActivityStateValues.find(value => value === source.state)
  const stamp = finite(source.at)
  const at = stamp && stamp > 0 && Number.isSafeInteger(stamp) ? stamp : 0
  if (state === 'unsupported') return { state, at, complete: false, items: [] }
  if (state !== 'ok' || !at ||
      typeof source.complete !== 'boolean' || !Array.isArray(source.items)) {
    return { state: 'failed', at, reason: source.reason === 'timeout' ? 'timeout' : 'unavailable', complete: false, items: [] }
  }
  const items: T[] = []
  for (const item of source.items) {
    const row = isJsonObject(item) ? decode(item) : undefined
    if (row !== undefined) items.push(row)
  }
  return { state, at, complete: source.complete && items.length === source.items.length, items }
}

function activityTask(row: Record<string, unknown>, sessionId: string): ActivityTask | undefined {
  if (row.sessionId !== sessionId || !validId(row.taskId) || typeof row.running !== 'boolean' ||
      (row.failed !== undefined && typeof row.failed !== 'boolean') ||
      (row.command !== undefined && typeof row.command !== 'string') ||
      (row.description !== undefined && typeof row.description !== 'string')) return
  return { taskId: row.taskId, sessionId, running: row.running, failed: row.failed,
    toolCallId: text(row.toolCallId), command: row.command, description: row.description }
}

export function activitySubagent(row: Record<string, unknown>, sessionId: string): ActivitySubagent | undefined {
  if (row.parentSessionId !== sessionId || !validId(row.subagentId) || row.childSessionId === sessionId ||
      (row.childSessionId !== undefined && !validId(row.childSessionId))) return
  return {
    subagentId: row.subagentId,
    canMessage: typeof row.canMessage === 'boolean' ? row.canMessage : undefined,
    parentSessionId: sessionId,
    childSessionId: row.childSessionId,
    subagentType: text(row.subagentType),
    description: text(row.description),
    taskPreview: text(row.taskPreview),
    startedAtEpochMs: finite(row.startedAtEpochMs),
    durationMs: finite(row.durationMs),
    turnCount: finite(row.turnCount),
    toolCallCount: finite(row.toolCallCount),
    tokensUsed: finite(row.tokensUsed),
    contextWindowTokens: finite(row.contextWindowTokens),
    contextUsagePct: finite(row.contextUsagePct),
    toolsUsed: Array.isArray(row.toolsUsed) ? row.toolsUsed.filter(validId) : undefined,
    errorCount: finite(row.errorCount),
  }
}

function activityProcess(row: Record<string, unknown>): ActivityProcess | undefined {
  if (!validId(row.taskId)) return
  const pid = finite(row.pid)
  return { taskId: row.taskId, command: text(row.command), description: text(row.description),
    monitorDescription: text(row.monitorDescription), pid: pid && pid > 0 && Number.isSafeInteger(pid) ? pid : undefined }
}

export const tasksRpc = {
  async messageSubagent(this: TransportCore, target: Target & { runtimeId: string }, agentAddress: string, content: ContentBlock[], queue: boolean) {
    requireSession(target.sessionId)
    if (!validId(agentAddress) || !content.some(block => block.type === 'text' ? validId(block.text) : block.type === 'image' && validId(block.data))) {
      throw new Error('请指定子代理并填写消息')
    }
    if (target.runtimeId === 'grok') {
      const first = content[0]
      if (content.length !== 1 || first.type !== 'text' || typeof first.text !== 'string' || new TextEncoder().encode(first.text).length > 32 * 1024) {
        throw new Error('Grok 子代理仅支持 32 KiB 以内的单条文字消息')
      }
    }
    const body: ActivityRequest = { ...target, agentAddress, content, queue }
    const result = await postResult(this, SESSION_PATH.SubagentMessage, body, { idempotencyKey: newIdempotencyKey() })
    if (!isJsonObject(result) || !validId(result.messageId) || (result.subagentId != null && result.subagentId !== agentAddress)) {
      throw new Error('子代理未返回匹配的投递回执')
    }
    return result.messageId
  },

  async sessionActivity(this: TransportCore, sessionId: string, runtimeId: string, cwd: string): Promise<Activity> {
    requireSession(sessionId)
    const body: ActivityRequest = { sessionId, runtimeId, cwd }
    const result = await postResult(this, SESSION_PATH.Activity, body, { timeoutMs: 8500 })
    if (!isJsonObject(result) || result.sessionId !== sessionId || result.runtimeId !== runtimeId) {
      throw new Error('会话活动归属不匹配')
    }
    const tasks = activitySource(result.tasks, row => activityTask(row, sessionId))
    const subagents = activitySource(result.subagents, row => activitySubagent(row, sessionId))
    const probe = activitySource(result.probe, activityProcess)
    const snapshot: Activity = { sessionId, runtimeId, tasks, subagents, probe }
    if (tasks.complete && probe.complete && Array.isArray(result.detached)) {
      const owned = new Set(tasks.items.map(row => row.taskId))
      const alive = new Set(probe.items.map(row => row.taskId))
      const detached: ActivityProcess[] = []
      for (const raw of result.detached) {
        const row = isJsonObject(raw) ? activityProcess(raw) : undefined
        if (!row || !alive.has(row.taskId) || owned.has(row.taskId)) return snapshot
        detached.push(row)
      }
      snapshot.detached = detached
    }
    return snapshot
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
    if (!validId(subagentId)) throw new Error('需要 subagentId')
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
    if (!validId(taskId)) throw new Error('需要 taskId')
    const result = await postResult(this, SESSION_PATH.TaskKill, { taskId, sessionId, source } satisfies ActivityRequest, {
      idempotencyKey: idempotencyKey ?? newIdempotencyKey(),
    })
    if (!isJsonObject(result) || result.taskId !== taskId) throw new Error('任务归属不匹配')
    const outcome = TaskKillOutcomeValues.find(value => value === result.outcome)
    if (!outcome) throw new Error('无效的任务终止结果')
    return outcome
  },

  async taskOutput(this: TransportCore, taskId: string, session: Target): Promise<TaskLog> {
    requireSession(session.sessionId)
    if (!validId(taskId)) throw new Error('需要 taskId')
    const path = SESSION_PATH.TaskOutput
    const res = await this.fetch(this.url(path), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ taskId, sessionId: session.sessionId, cwd: session.cwd } satisfies ActivityRequest),
    })
    const raw = await readRpcJson(res)
    assertRpcOk(res, raw, 'task output failed')
    const response = requireRpcObject(raw, path, res.status)
    const task = requireRpcObject(response.task, path, res.status)
    if (response.ok !== true || task.taskId !== taskId ||
        (response.sessionId !== undefined && response.sessionId !== session.sessionId) ||
        (task.sessionId !== undefined && task.sessionId !== session.sessionId)) {
      throw new Error('任务归属不匹配')
    }
    if (['command', 'description', 'output', 'outputFile'].some(k => task[k] !== undefined && typeof task[k] !== 'string') ||
        ['completed', 'running', 'failed', 'truncated'].some(k => task[k] !== undefined && typeof task[k] !== 'boolean') ||
        (task.running === true && task.completed === true) ||
        (task.pid !== undefined && !Number.isSafeInteger(task.pid))) throw new Error('无效的任务日志')
    return task as TaskLog
  },
}
