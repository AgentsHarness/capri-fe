import type { StoreApi } from 'zustand'
import type { AcpEvent, ToolCall } from '../../api/types'
import type { HostSession } from '../../api/types/sessions'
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

function trackTool(prev: SessionActivity | undefined, id: string, activity?: ToolActivity | 'end'): SessionActivity | undefined {
  const known = prev?.tools?.get(id)
  if (activity === 'end') {
    if (!known && prev && (prev.tools?.size || prev.kind !== 'tool')) return prev
    const tools = new Map(prev?.tools)
    tools.delete(id)
    // 旧调用的结束不能盖掉后来开始的思考、回复或并行工具。
    if (prev && known && prev.kind !== known) return { ...prev, tools }
    return { kind: remainingActivity(tools), tools }
  }
  const kind = activity ?? known ?? 'tool'
  if (known === kind) return prev
  const tools = new Map(prev?.tools)
  tools.set(id, kind)
  return { kind, tools }
}

function updateTool(prev: SessionActivity | undefined, call: ToolCall, start: boolean) {
  const id = toolCallIdOf(call) ?? ''
  if (call.status && call.status !== 'pending' && call.status !== 'in_progress') return trackTool(prev, id, 'end')
  if (!start && !call.status && !prev?.tools?.has(id)) return prev
  return trackTool(prev, id, call.title || call.rawInput ? toolActivity(call) : undefined)
}

function nextActivity(prev: SessionActivity | undefined, ev: AcpEvent): SessionActivity | undefined {
  const tools = prev?.tools
  function phase(kind: ActivityKind, thoughtId?: string) {
    return prev?.kind === kind && prev.thoughtId === thoughtId ? prev : { kind, thoughtId, tools }
  }
  function endThought(id?: string) {
    if (prev?.kind !== 'thinking' || !id || (prev.thoughtId && id !== prev.thoughtId)) return prev
    return phase(remainingActivity(tools))
  }
  switch (ev.type) {
    case 'trimmed':
      switch (ev.activity) {
        case 'thinking': return phase('thinking', ev.activityId)
        case 'thought_end': return endThought(ev.activityId)
        case 'replying': return phase('replying')
        case 'tool': {
          const kind = ev.toolKind
          if (kind != null && kind !== 'tool' && kind !== 'waiting' && kind !== 'subagent') return prev
          return trackTool(prev, ev.activityId ?? '', kind)
        }
        case 'tool_end': return trackTool(prev, ev.activityId ?? '', 'end')
        case 'none': return prev
        // 旧 Host 只传序号，切走前的阶段已经不可靠，改用会话概览。
        default: return undefined
      }
    case 'thought':
      return ev.text ? phase('thinking', ev.thoughtId) : endThought(ev.thoughtId)
    case 'gen_rate':
      if (ev.active === false && (prev?.kind === 'thinking' || prev?.kind === 'replying')) {
        return phase(remainingActivity(tools))
      }
      return prev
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
    if (state.hostId !== prev.hostId || state.selectedHostId !== prev.selectedHostId || state.guestIdentity !== prev.guestIdentity) {
      if (state.sessionActivity?.size) api.setState({ sessionActivity: undefined })
      return
    }
    if (state.sessionId === prev.sessionId && state.sessions === prev.sessions) return
    const sessionActivity = new Map(state.sessionActivity)
    let changed = false
    if (state.sessions !== prev.sessions) {
      for (const id of sessionActivity.keys()) {
        const row = state.sessions.find(s => s.sessionId === id)
        if (!row || row.status?.state === 'idle') {
          sessionActivity.delete(id)
          changed = true
        }
      }
    }
    // 中途打开的长调用可能只有恢复的条目。切走清空条目前保留它的阶段。
    const leaving = prev.sessionId
    if (leaving && leaving !== state.sessionId && !state.guestIdentity && !state.sessionActivity?.has(leaving) &&
        state.sessions.some(s => s.sessionId === leaving && s.status?.state === 'active')) {
      const kind = sessionActivityKind(prev, leaving)
      if (kind !== 'waiting') {
        sessionActivity.set(leaving, { kind })
        changed = true
      }
    }
    if (changed) api.setState({ sessionActivity })
  })
}

function snapshotActivity(action?: string): ActivityKind {
  switch (action) {
    case 'thought':
    case 'agent_thought_chunk': return 'thinking'
    case 'chunk':
    case 'agent_message_chunk': return 'replying'
    case 'tool_call': return 'tool'
    case 'retry_state': return 'retrying'
    default: return 'waiting'
  }
}

/** 直连首帧可能落在长工具调用中间，直到调用结束都没有新的阶段事件。 */
export function seedSessionActivity(state: ChatState, set: SetState, ev: Extract<AcpEvent, { type: 'hello' }>) {
  if (state.guestIdentity || ev.hostId !== state.hostId || !Array.isArray(ev.roster)) return
  const sessionActivity = new Map(state.sessionActivity)
  for (const row of ev.roster) {
    if (!row?.busy || row.sessionId === state.sessionId || sessionActivity.has(row.sessionId)) continue
    const kind = row.compacting ? 'compacting' : snapshotActivity(row.lastAction)
    if (kind !== 'waiting') sessionActivity.set(row.sessionId, { kind })
  }
  if (sessionActivity.size !== (state.sessionActivity?.size ?? 0)) set({ sessionActivity })
}

export function sessionActivityKind(state: ChatState, id: string, overview?: HostSession): ActivityKind {
  const live = state.sessionActivity?.get(id)
  if (state.sessionId !== id || state.historyLoading || state.historyLoadingMore) {
    if (live) return live.kind
    if (overview?.sessionId !== id || state.guestIdentity) return 'waiting'
    if (overview.state === 'compacting') return 'compacting'
    return overview.state === 'running' ? snapshotActivity(overview.action) : 'waiting'
  }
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
