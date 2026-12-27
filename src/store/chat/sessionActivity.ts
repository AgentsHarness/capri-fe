import type { StoreApi } from 'zustand'
import type { AcpEvent, ToolCall } from '../../api/types'
import { TURN_TERMINAL_TYPES } from '../../api/types/events.generated'
import { entryRunning, isTurnEndLine } from '../../scrollback/entryState'
import { extractSessionUpdate } from './entries'
import { notifSessionId, type WireEvent } from './events/wire'
import { isBgPlumbingTool, isTaskSpawnTool, toolCallIdOf, toolTitle, toolVariant } from './tools'
import type { ChatState, SetState } from './types'

type ToolActivity = 'tool' | 'waiting' | 'subagent'
export type ActivityKind = ToolActivity | 'thinking' | 'replying' | 'compacting' | 'retrying' | 'verifying' | 'cancelling'

// 只记阶段和未结束的调用，不在侧栏复制消息正文或工具参数。
export type SessionActivity = {
  kind: ActivityKind
  thoughtId?: string
  tools?: ReadonlyMap<string, ToolActivity>
}

function toolActivity(call: ToolCall): ToolActivity {
  const title = toolTitle(call).trim()
  if (isTaskSpawnTool(call) || title === 'spawnAgent') return 'subagent'
  if (/^(sleep|wait|waitAgent|waitForAgent|wait_agent|wait_for_agent)\b/i.test(title)) return 'waiting'
  if (isBgPlumbingTool(call) && !/^kill/i.test(title) && toolVariant(call) !== 'KillTask') return 'waiting'
  return 'tool'
}

function remainingActivity(tools?: SessionActivity['tools']): ToolActivity {
  if (!tools?.size) return 'waiting'
  return Array.from(tools.values()).at(-1) ?? 'waiting'
}

function updateTool(prev: SessionActivity | undefined, call: ToolCall, start: boolean): SessionActivity | undefined {
  const id = toolCallIdOf(call) ?? ''
  const known = prev?.tools?.get(id)
  if (call.status && call.status !== 'pending' && call.status !== 'in_progress') {
    if (!known && !start && prev?.kind !== 'tool') return prev
    const tools = new Map(prev?.tools)
    tools.delete(id)
    // 旧调用的结束不能盖掉后来开始的思考、回复或并行工具。
    if (prev && known && prev.kind !== known) return { ...prev, tools }
    return { kind: remainingActivity(tools), tools }
  }
  if (!start && !known && !call.status) return prev
  const kind = known && !call.title && !call.rawInput ? known : toolActivity(call)
  if (known === kind) return prev
  const tools = new Map(prev?.tools)
  tools.set(id, kind)
  return { kind, tools }
}

function nextActivity(prev: SessionActivity | undefined, ev: AcpEvent): SessionActivity | undefined {
  const tools = prev?.tools
  function phase(kind: ActivityKind, thoughtId?: string) {
    return prev?.kind === kind && prev.thoughtId === thoughtId ? prev : { kind, thoughtId, tools }
  }
  switch (ev.type) {
    case 'thought':
      if (ev.text) return phase('thinking', ev.thoughtId)
      if (prev?.kind !== 'thinking' || !ev.thoughtId || ev.thoughtId !== prev.thoughtId) return prev
      return phase(remainingActivity(tools))
    case 'chunk': return ev.text ? phase('replying') : prev
    case 'image': return ev.role === 'user' ? prev : phase('replying')
    case 'tool_call': return updateTool(prev, ev.toolCall, true)
    case 'tool_call_update': return updateTool(prev, ev.toolCallUpdate, false)
    case 'status':
      if (ev.retrying) return phase('retrying')
      return ev.retrying === false && prev?.kind === 'retrying' ? phase('waiting') : prev
  }

  const { tag, fields } = ev.type === 'session_notification'
    ? extractSessionUpdate(ev.params)
    : { tag: ev.type, fields: 'update' in ev ? ev.update : undefined }
  if (tag && (TURN_TERMINAL_TYPES.has(tag) || tag === 'error')) return undefined
  switch (tag) {
    case 'agent_thought_chunk': return phase('thinking')
    case 'agent_message_chunk': return phase('replying')
    case 'tool_call':
    case 'tool_call_update': return fields ? updateTool(prev, fields, tag === 'tool_call') : prev
    case 'tool_call_delta_chunk':
    case 'hook_run_started': return phase('tool')
    case 'subagent_spawned': return phase('subagent')
    case 'subagent_finished': return prev?.kind === 'subagent' ? phase('waiting') : prev
    case 'reasoning_completed': return prev?.kind === 'thinking' ? phase(remainingActivity(tools)) : prev
    case 'hook_execution': return prev?.kind === 'tool' ? phase(remainingActivity(tools)) : prev
    case 'auto_compact_started': return phase('compacting')
    case 'auto_compact_completed':
    case 'auto_compact_failed':
    case 'auto_compact_cancelled':
    case 'response_started':
    case 'response_completed': return phase(remainingActivity(tools))
    case 'auto_recovery_started': return phase('retrying')
    case 'auto_recovery_exhausted': return phase('waiting')
    case 'retry_state':
      return phase(fields?.type === 'failed' || fields?.type === 'exhausted' ? 'waiting' : 'retrying')
    case 'goal_updated':
      if (fields?.verifying_completion || fields?.verifyingCompletion) return phase('verifying')
      return prev?.kind === 'verifying' ? phase('waiting') : prev
    default: return prev
  }
}

export function trackSessionActivity(state: ChatState, set: SetState, ev: WireEvent) {
  if (state.guestIdentity || ev.msgSeq != null) return
  if (ev.type === 'local_sse_disconnected' || (ev.type === 'hub_conn' && !ev.online) ||
      ev.type === 'resync' || ev.type === 'live_gap') {
    if (state.sessionActivity?.size) set({ sessionActivity: undefined })
    return
  }
  const id = notifSessionId(ev)
  if (!id) return
  const prev = state.sessionActivity?.get(id)
  const next = nextActivity(prev, ev)
  if (prev === next) return
  const sessionActivity = new Map(state.sessionActivity)
  if (next) sessionActivity.set(id, next)
  else sessionActivity.delete(id)
  set({ sessionActivity })
}

/** 名册刷新可能补上漏掉的回合终态。切换当前会话时保留其他会话的进度。 */
export function watchActivityRoster(api: StoreApi<ChatState>) {
  return api.subscribe((state, prev) => {
    if (!state.sessionActivity?.size) return
    if (state.hostId !== prev.hostId || state.selectedHostId !== prev.selectedHostId || state.guestIdentity !== prev.guestIdentity) {
      api.setState({ sessionActivity: undefined })
      return
    }
    if (state.sessions === prev.sessions) return
    const sessionActivity = new Map(state.sessionActivity)
    for (const id of sessionActivity.keys()) {
      const row = state.sessions.find(s => s.sessionId === id)
      if (!row || row.status?.state === 'idle') sessionActivity.delete(id)
    }
    if (sessionActivity.size !== state.sessionActivity.size) api.setState({ sessionActivity })
  })
}

export function sessionActivityKind(state: ChatState, id: string): ActivityKind {
  const live = state.sessionActivity?.get(id)
  if (state.sessionId !== id || state.historyLoading || state.historyLoadingMore) return live?.kind ?? 'waiting'
  if (state.phaseText === 'Cancelling…') return 'cancelling'
  if (state.compaction?.sessionId === id) return 'compacting'
  if (state.retrying) return 'retrying'
  if (live) return live.kind

  // 中途打开一个运行中的会话，第一条直播到来前可用已恢复的回合尾部。
  if (state.openThoughtId) return 'thinking'
  if (state.openAssistantId) return 'replying'
  const last = state.entries.findLast(e => e.kind === 'user' || isTurnEndLine(e) || entryRunning(e))
  if (last?.kind === 'tool') return toolActivity(last.raw ?? { title: last.title })
  if (last?.kind === 'subagent') return 'subagent'
  if (last?.kind === 'thought') return 'thinking'
  if (last?.kind === 'assistant') return 'replying'
  return 'waiting'
}
