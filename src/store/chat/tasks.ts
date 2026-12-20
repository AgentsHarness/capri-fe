import type { ScheduledTask, ScrollEntry, TopTask } from '../../api/types'
import type { ActivityTask } from '../../api/types/session.payloads.generated'
import type { ChatState, SetState } from './types'
import { nid } from './ids'
import { withCamelAliases } from './events/normalize'
import { isJsonObject } from '../../api/rpc/core'
import { nonBlankStr, wireTaskId } from './util'
import { commandTaskPatch } from './commandTasks'

// ── scheduled tasks (/loop) ───────────────────────────────────────
// Both SSE carriers (session_notification tag + standalone event) route
// through these helpers keyed by taskId, so dual delivery never dupes.

/**
 * Normalize a scheduled-task payload into store shape. Accepts the host
 * contract envelope (`task: { taskId, prompt, interval, nextFireAt }`),
 * a flat fields object (snake_case / camelCase), or a standalone event
 * object carrying `task`.
 */
export function parseScheduledTask(src: Record<string, unknown> | undefined): ScheduledTask | null {
  if (!src || typeof src !== 'object') return null
  const o = src as Record<string, unknown>
  const inner =
    o.task && typeof o.task === 'object' && !Array.isArray(o.task)
      ? (o.task as Record<string, unknown>)
      : o
  const taskId = wireTaskId(inner.task_id, inner.taskId)
  if (!taskId) return null
  const prompt =
    (typeof inner.prompt === 'string' && inner.prompt) ||
    (typeof inner.description === 'string' && inner.description) ||
    ''
  let interval = typeof inner.interval === 'string' ? inner.interval : ''
  if (!interval && typeof inner.interval_secs === 'number' && inner.interval_secs > 0) {
    interval = `${inner.interval_secs}s`
  }
  if (!interval) {
    // The agent's wire payload calls the schedule human_schedule — the
    // host normalizes it to `interval`, but tolerate the raw shape too.
    interval =
      (typeof inner.human_schedule === 'string' && inner.human_schedule) ||
      (typeof inner.humanSchedule === 'string' && inner.humanSchedule) ||
      ''
  }
  const nextRaw = inner.next_fire_at ?? inner.nextFireAt
  return {
    taskId,
    prompt,
    interval,
    ...(nextRaw != null && nextRaw !== '' ? { nextFireAt: String(nextRaw) } : {}),
  }
}

/** Upsert a scheduled task by taskId (create or replace). */
export function upsertScheduledTask(set: SetState, task: ScheduledTask | null): void {
  if (!task || !task.taskId) return
  set((s) => {
    if (s.scheduledTasks.some((t) => t.taskId === task.taskId)) {
      return {
        scheduledTasks: s.scheduledTasks.map((t) =>
          t.taskId === task.taskId ? { ...t, ...task } : t,
        ),
      }
    }
    return { scheduledTasks: [...s.scheduledTasks, task] }
  })
}

/** Remove a scheduled task by taskId (idempotent). */
export function removeScheduledTask(set: SetState, taskId: string): void {
  if (!taskId) return
  set((s) => ({
    scheduledTasks: s.scheduledTasks.filter((t) => t.taskId !== taskId),
  }))
}

/** scheduled_task_fired — update ONLY nextFireAt (when the event carries it). */
export function updateScheduledTaskFire(set: SetState, taskId: string, nextFireAt: unknown): void {
  if (!taskId || nextFireAt == null || nextFireAt === '') return
  set((s) => ({
    scheduledTasks: s.scheduledTasks.map((t) =>
      t.taskId === taskId ? { ...t, nextFireAt: String(nextFireAt) } : t,
    ),
  }))
}

/**
 * scheduled_task_deleted 的删除原因取值：事件顶层 → params → rawParams
 * （都没有时 "unknown"）。宿主已把 reason 归一化到顶层，回退链用于
 * 旧宿主 / 其他生产者的载荷。
 */
export function scheduledTaskDeleteReason(
  top: unknown,
  params?: Record<string, unknown>,
  rawParams?: Record<string, unknown>,
): string {
  const r =
    (typeof top === 'string' && top.trim()) ||
    (typeof params?.reason === 'string' && params.reason.trim()) ||
    (typeof rawParams?.reason === 'string' && rawParams.reason.trim())
  return r || 'unknown'
}

/** 删除原因 → 可见提示文案；unknown/缺失 → 定时任务已移除。 */
export function scheduledTaskDeletedText(reason: string): string {
  switch (reason) {
    case 'expired':
      return '定时任务已过期'
    case 'completed':
      return '定时任务已完成'
    case 'deleted':
      return '定时任务已删除'
    case 'shutdown':
      return '定时任务已暂停（会话关闭时清理，任务仍在，恢复会话后重新生效）'
    default:
      return '定时任务已移除'
  }
}

/** Normalize the runtime event and native task_snapshot once for live and replay. */
export function taskEventFields(fields: Record<string, unknown>) {
  const outer = withCamelAliases(fields)
  if (outer.taskSnapshot !== undefined && !isJsonObject(outer.taskSnapshot)) return
  const task = outer.taskSnapshot ? withCamelAliases(outer.taskSnapshot) : outer
  const taskId = wireTaskId(task.taskId, outer.taskId)
  const sessionId = task.ownerSessionId ?? task.sessionId ?? outer.ownerSessionId ?? outer.sessionId
  if (!taskId.trim() || (sessionId !== undefined && typeof sessionId !== 'string')) return
  for (const row of [outer, task]) {
    const owners = [row.ownerSessionId, row.owner_session_id, row.sessionId, row.session_id]
    if (owners.some(owner => owner && owner !== sessionId) ||
        [row.taskId, row.task_id].some(id => id != null && wireTaskId(id) !== taskId)) return
  }
  return {
    taskId,
    sessionId,
    toolCallId: nonBlankStr(task.toolCallId) ?? nonBlankStr(outer.toolCallId),
    command: nonBlankStr(task.displayCommand) ?? nonBlankStr(task.command),
    description: nonBlankStr(task.description),
    monitorDescription: nonBlankStr(task.monitorDescription),
    outputFile: nonBlankStr(task.outputFile),
    output: typeof task.output === 'string' ? task.output : undefined,
    explicitlyKilled: task.explicitlyKilled === true,
    failed: task.failed === true || task.explicitlyKilled === true ||
      (typeof task.exitCode === 'number' && task.exitCode !== 0) || !!nonBlankStr(task.signal),
  }
}

/** Terminals outlive the visible page and win over pending registry and log reads. */
export function taskTerminalPatch(state: ChatState, finished: Set<string>, failed?: boolean): Partial<ChatState> {
  const patch: Partial<ChatState> = { activityFinished: finished }
  if (state.runningProbeTaskIds?.some(id => finished.has(id))) {
    patch.runningProbeTaskIds = state.runningProbeTaskIds.filter(id => !finished.has(id))
  }
  if (state.detachedTasks?.some(task => finished.has(task.taskId))) {
    patch.detachedTasks = state.detachedTasks.filter(task => !finished.has(task.taskId))
  }
  const viewer = state.viewerTask
  if (viewer && finished.has(viewer.taskId) && !state.activityFinished?.has(viewer.taskId) && !viewer.completed &&
      (!viewer.sessionId || viewer.sessionId === state.sessionId) && (!viewer.cwd || viewer.cwd === state.cwd)) {
    patch.viewerTask = { ...viewer, running: false, completed: true, failed: failed ?? viewer.failed }
  }
  return patch
}

export function handleTaskBackgrounded(
  get: () => ChatState,
  set: SetState,
  fields: Record<string, unknown>,
): void {
  const task = taskEventFields(fields)
  if (!task || (task.sessionId && task.sessionId !== get().sessionId) || get().activityFinished?.has(task.taskId)) return
  const { taskId: id, command, monitorDescription: monitor, description, outputFile } = task
  // A LIVE task_backgrounded for a task already in the top strip (it came
  // from the registry sync): it is now a genuine live scrollback row — drop
  // the strip row and create the entry below.
  if (get().topTasks.some((t) => t.taskId === id)) {
    set({ topTasks: get().topTasks.filter((t) => t.taskId !== id) })
  }
  if (Object.hasOwn(get().bgTaskIndex, id)) return // already tracked

  const replay = get().entries.find(entry => entry.kind === 'bg_task' && entry.taskId === id)
  if (replay?.kind === 'bg_task') {
    if (replay.status !== 'started') return
    set(state => ({
      bgTaskIndex: { ...state.bgTaskIndex, [id]: replay.id },
      entries: state.entries.map(entry => entry.id === replay.id
        ? { ...replay, running: true, finishedAt: undefined, toolCallId: task.toolCallId ?? replay.toolCallId,
            command: command ?? replay.command, outputFile: outputFile ?? replay.outputFile }
        : entry),
    }))
    return
  }

  // Legacy / reparented monitors bake "[monitor] <desc>" into command.
  const monitorPrefix = command?.startsWith('[monitor] ')
    ? nonBlankStr(command.slice('[monitor] '.length))
    : undefined

  const title =
    monitor ??
    monitorPrefix ??
    description ??
    command ??
    `Task ${id.slice(0, 8)}`

  // When title is a human description, keep the raw command as secondary detail.
  const detail =
    command && command !== title && !monitorPrefix ? command : undefined

  const eid = nid()
  set((s) => ({
    bgTaskIndex: { ...s.bgTaskIndex, [id]: eid },
    entries: [
      ...s.entries,
      {
        id: eid,
        kind: 'bg_task',
        title,
        status: 'started',
        running: true,
        taskId: id,
        toolCallId: task.toolCallId,
        command: command ?? undefined,
        outputFile,
        detail,
        output: '',
        isMonitor: !!monitor || !!monitorPrefix,
      },
    ],
  }))
}

/** An already_exited or not_found receipt ends local task control. */
export function settleUntrackedTask(
  get: () => ChatState,
  set: SetState,
  taskId: string,
): void {
  if (!taskId) return
  const s = get()
  const entryId = s.bgTaskIndex[taskId]
  const patch: Partial<ChatState> = {
    ...taskTerminalPatch(s, new Set(s.activityFinished).add(taskId)),
    topTasks: s.topTasks.filter((t) => t.taskId !== taskId),
  }
  if (entryId) {
    const entry = s.entries.find(row => row.id === entryId)
    if (entry?.kind === 'bg_task' && entry.running && entry.toolCallId) {
      handleTaskCompleted(get, set, { taskId, toolCallId: entry.toolCallId })
      return
    }
    patch.entries = s.entries.map((e) =>
      e.id === entryId && e.kind === 'bg_task' && e.running
        ? { ...e, running: false, status: 'completed' as const, finishedAt: Date.now() }
        : e,
    )
    const idx = { ...s.bgTaskIndex }
    delete idx[taskId]
    patch.bgTaskIndex = idx
  }
  set(patch)
}

/**
 * kill 请求已发出、等待 task_completed 的瞬态文案。点亮在 actions/sessionOperations.ts
 * 的 killTask；熄灭在 handleTaskCompleted（任务结算即终态，不能再当成一个
 * 持续计时的阶段——状态行会在没有活动标签时按 phaseText 计时）。
 */
export const TASK_KILL_STATUS_TEXT = '正在终止后台任务…'

/** 熄灭 kill 瞬态：只动自己点亮的那条 phaseText，不碰 Cancelling…/Compacting… 等。 */
function clearTaskKillStatus(get: () => ChatState, set: SetState): void {
  const s = get()
  if (s.phaseText !== TASK_KILL_STATUS_TEXT) return
  set({
    phaseText:
      s.conn === 'busy' ? 'Waiting for response…' : s.awaitingNext ? '待处理' : '就绪',
  })
}

/** task_completed — settle a bg_task entry (finish flash). */
export function handleTaskCompleted(
  get: () => ChatState,
  set: SetState,
  fields: Record<string, unknown>,
): void {
  const state = get()
  const snap = taskEventFields(fields)
  if (!snap || (snap.sessionId && snap.sessionId !== state.sessionId)) return
  const { taskId: id, output: snapOut, command: snapCmd, description: snapDesc } = snap
  const finished = new Set(state.activityFinished).add(id)
  const terminal = taskTerminalPatch(state, finished, snap.failed)
  const viewer = terminal.viewerTask ?? state.viewerTask
  if (viewer?.taskId === id && (!viewer.sessionId || viewer.sessionId === state.sessionId) &&
      (!viewer.cwd || viewer.cwd === state.cwd) && snapOut != null && snapOut.length >= (viewer.output?.length ?? 0)) {
    terminal.viewerTask = { ...viewer, output: snapOut }
  }
  if (snap.explicitlyKilled) clearTaskKillStatus(get, set)
  if (state.topTasks.some(task => task.taskId === id)) {
    terminal.topTasks = state.topTasks.filter(task => task.taskId !== id)
  }
  const entryId = Object.hasOwn(state.bgTaskIndex, id) ? state.bgTaskIndex[id] : undefined
  const previous = state.entries.find((entry): entry is Extract<ScrollEntry, { kind: 'bg_task' }> =>
    entry.kind === 'bg_task' && (entryId ? entry.id === entryId : entry.taskId === id))
  const title = previous?.title ?? (snapDesc || snapCmd || `Task ${id.slice(0, 8)}`)
  const task: Extract<ScrollEntry, { kind: 'bg_task' }> = {
    ...previous,
    id: previous?.id ?? nid(),
    kind: 'bg_task',
    title,
    taskId: id,
    toolCallId: previous?.toolCallId ?? snap.toolCallId,
    status: previous?.status === 'failed' || snap.failed ? 'failed' : 'completed',
    running: false,
    finishedAt: previous?.finishedAt ?? Date.now(),
    command: snapCmd ?? previous?.command,
    outputFile: previous?.outputFile ?? snap.outputFile,
    isMonitor: previous?.isMonitor || !!snap.monitorDescription,
    output: snapOut != null && snapOut.length >= (previous?.output?.length ?? 0) ? snapOut : previous?.output ?? '',
    detail: previous ? previous.detail : snapCmd && snapCmd !== title ? snapCmd : undefined,
  }
  const merged = commandTaskPatch(state, task)
  if (merged) {
    set({ ...terminal, ...merged })
  } else if (previous) {
    set({ ...terminal, entries: state.entries.map(entry => entry === previous ? task : entry) })
  } else {
    set(current => ({
      ...terminal, bgTaskIndex: { ...current.bgTaskIndex, [id]: task.id }, entries: [...current.entries, task],
    }))
  }
}

/** Derive a top-strip row from a registry task, a native snapshot or a live row. */
export function topTaskFrom(src: Partial<TopTask & ActivityTask>): TopTask | null {
  const { taskId } = src
  if (!taskId) return null
  const command = nonBlankStr(src.command)
  const title = nonBlankStr(src.description) ?? nonBlankStr(src.title) ?? command ?? `Task ${taskId.slice(0, 8)}`
  return {
    taskId,
    title,
    ...(command ? { command } : {}),
    ...(src.outputFile ? { outputFile: src.outputFile } : {}),
    ...(src.isMonitor ? { isMonitor: true } : {}),
  }
}

/** Only a complete native background_tasks event replaces strip membership. */
export function handleBackgroundTasks(
  get: () => ChatState,
  set: SetState,
  fields: Record<string, unknown>,
): void {
  if (!Array.isArray(fields.tasks)) return
  const state = get()
  const finished = new Set(state.activityFinished)
  const snapshot = new Map<string, TopTask>()
  const ended = new Map<string, boolean>()
  let partial = fields.truncated === true
  for (const raw of fields.tasks) {
    const task = isJsonObject(raw) ? taskEventFields(raw) : undefined
    if (!task || (task.sessionId && task.sessionId !== state.sessionId) ||
        (raw.status == null && raw.running === undefined) ||
        (raw.status != null && !['running', 'completed', 'failed'].includes(raw.status)) ||
        (raw.running !== undefined && typeof raw.running !== 'boolean')) {
      partial = true
      continue
    }
    const { taskId } = task
    const failed = task.failed || raw.status === 'failed'
    if (failed || raw.status === 'completed' || raw.running === false) {
      finished.add(taskId)
      ended.set(taskId, failed)
      continue
    }
    if (finished.has(taskId)) continue
    const row = topTaskFrom({ ...task, isMonitor: raw.kind === 'monitor' || !!task.monitorDescription })
    if (row) snapshot.set(taskId, row)
  }
  const retained = partial ? state.topTasks.filter(task => !snapshot.has(task.taskId)) : []
  const incoming = [...snapshot.values()].filter(task => !Object.hasOwn(state.bgTaskIndex, task.taskId))
  const topTasks = [...retained, ...incoming].filter(task => !finished.has(task.taskId))
  const bgTaskIndex = { ...state.bgTaskIndex }
  const entries = state.entries.map(entry => {
    if (entry.kind !== 'bg_task' || !entry.running || !entry.taskId || !ended.has(entry.taskId)) return entry
    delete bgTaskIndex[entry.taskId]
    return { ...entry, running: false, status: ended.get(entry.taskId) ? 'failed' as const : 'completed' as const, finishedAt: Date.now() }
  })
  set({ ...taskTerminalPatch(state, finished, state.viewerTask && ended.get(state.viewerTask.taskId)),
    topTasks, entries, bgTaskIndex })
}
