import type { ScrollEntry } from '../../api/types'
import type { ActivitySubagent } from '../../api/types/session.payloads.generated'
import type { ChatState } from './types'
import { nid } from './ids'

type AgentEntry = Extract<ScrollEntry, { kind: 'subagent' }>

/** Registry snapshots and progress events share the same public counters. */
export function mergeSubagentProgress(
  entry: AgentEntry,
  row: ActivitySubagent,
  description?: string,
): AgentEntry {
  if (!entry.running) return entry
  // A registry read can finish after the next live progress tick. Keep the
  // counters from the more advanced sample, including its context gauge.
  if ((row.turnCount != null && entry.turns != null && row.turnCount < entry.turns) ||
      (row.toolCallCount != null && entry.toolCalls != null && row.toolCallCount < entry.toolCalls) ||
      (row.durationMs != null && entry.durationMs != null && row.durationMs < entry.durationMs)) return entry
  const changes: Partial<AgentEntry> = {
    title: entry.title === entry.subagentId || entry.title === entry.subagentType ? row.description || undefined : undefined,
    taskPreview: row.taskPreview,
    canMessage: row.canMessage,
    startedAt: row.startedAtEpochMs,
    durationMs: row.durationMs,
    turns: row.turnCount,
    toolCalls: row.toolCallCount,
    tokensUsed: row.tokensUsed,
    contextWindowTokens: row.contextWindowTokens,
    contextUsagePct: row.contextUsagePct,
    toolsUsed: row.toolsUsed,
    errorCount: row.errorCount,
  }
  if (entry.toolsUsed && row.toolsUsed && row.toolsUsed.length === entry.toolsUsed.length &&
      row.toolsUsed.every((tool, i) => tool === entry.toolsUsed![i])) {
    changes.toolsUsed = undefined
  }
  for (const key of Object.keys(changes) as (keyof AgentEntry)[]) {
    if (changes[key] === undefined || changes[key] === entry[key]) delete changes[key]
  }
  if (!Object.keys(changes).length && (!description || description === entry.detail)) return entry
  const next = { ...entry, ...changes }
  const detail = [
    next.turns != null ? 'turns=' + next.turns : undefined,
    next.toolCalls != null ? 'tools=' + next.toolCalls : undefined,
    next.contextUsagePct != null ? next.contextUsagePct + '%' : undefined,
    next.durationMs != null ? (next.durationMs / 1000).toFixed(0) + 's' : undefined,
  ].filter(Boolean).join(' ')
  return { ...next, detail: description || detail || entry.detail }
}

export function subagentEntryFrom(row: ActivitySubagent, now: number): AgentEntry {
  return mergeSubagentProgress({
    id: nid(),
    kind: 'subagent',
    title: row.description || row.subagentType || row.subagentId,
    status: 'started',
    running: true,
    startedAt: row.startedAtEpochMs ?? now,
    subagentId: row.subagentId,
    childSessionId: row.childSessionId,
    subagentType: row.subagentType,
  }, row)
}

/** Fold only after replay. A running-only registry cannot report a finish by omission. */
export function foldRunningSubagents(
  get: () => ChatState,
  rows: ActivitySubagent[],
  now: number,
): Pick<ChatState, 'entries' | 'subagentIndex' | 'subagentChildIndex' | 'subagentViews'> | null {
  const state = get()
  let { entries, subagentIndex, subagentChildIndex, subagentViews } = state
  for (const row of rows) {
    const { subagentId, childSessionId } = row
    if (row.parentSessionId !== state.sessionId || childSessionId === state.sessionId ||
        Object.hasOwn(state.pendingSubagentFinishes ?? {}, subagentId)) continue
    const id = Object.hasOwn(subagentIndex, subagentId) ? subagentIndex[subagentId] : undefined
    if (childSessionId && Object.hasOwn(subagentChildIndex, childSessionId) && subagentChildIndex[childSessionId] !== id) continue
    let entry: AgentEntry
    if (id) {
      const index = entries.findIndex(e => e.id === id)
      const current = entries[index]
      if (current?.kind !== 'subagent' || !current.running ||
          (childSessionId && current.childSessionId && current.childSessionId !== childSessionId)) continue
      entry = mergeSubagentProgress(current, row)
      if (childSessionId && !entry.childSessionId) entry = { ...entry, childSessionId }
      if (entry === current) continue
      entries = entries.with(index, entry)
    } else {
      entry = subagentEntryFrom(row, now)
      entries = [...entries, entry]
      subagentIndex = { ...subagentIndex, [subagentId]: entry.id }
    }
    if (childSessionId && !Object.hasOwn(subagentChildIndex, childSessionId)) {
      subagentChildIndex = { ...subagentChildIndex, [childSessionId]: entry.id }
      if (!Object.hasOwn(subagentViews, childSessionId)) {
        subagentViews = { ...subagentViews, [childSessionId]: { items: [], fetchState: 'idle' } }
      }
    }
  }
  return entries === state.entries ? null : { entries, subagentIndex, subagentChildIndex, subagentViews }
}
