import type { ChatState, SetState } from '../types'
import type { WireEvent } from './wire'
import { applyModeFlags, sessionModesPatch } from '../modeApply'
import { globalsFor } from '../globals'
import { currentRuntime } from '../runtimes'
import { permissionModeId, permissionOf } from '../modeView'
import { workspaceScope } from '../workspace'
import { modesFor } from '../modePersist'
import { fmtTok } from '../../../format'
import {
  sealThought,
} from '../stream'
import { appendEntry } from '../entries'
import { handleSubagentEvent } from '../subagentEvent'
import {
  handleTaskBackgrounded,
  handleTaskCompleted,
  handleBackgroundTasks,
  taskEventFields,
} from '../tasks'

// 支持 liveTaskCensus 的 host 已在任务事件前推送名册行；其余依赖磁盘扫描需主动刷新。
function refreshTaskRoster(state: ChatState) {
  const row = state.sessions?.find(s => s.sessionId === state.sessionId)
  if (!currentRuntime(state)?.capabilities.liveTaskCensus || row?.bgRunning == null) state.refreshSessions?.()
}

export function handleNotifCore(
  set: SetState,
  get: () => ChatState,
  ev: WireEvent,
  tag: string,
  fields: Record<string, unknown>,
): boolean {
  const { historyReplayActive } = globalsFor(get)
  const { bumpReseedGen, persistConfirmedPermission } = modesFor(get)
  switch (tag) {
          case 'subagent_spawned':
          case 'subagent_progress':
          case 'subagent_finished':
            handleSubagentEvent(get, set, tag, fields)
            // 收口归轮询（finish 事件可能丢）；新行出现时确保它在跑。
            // 可选调用：事件分发在部分测试里跑在精简 store 上。
            if (tag === 'subagent_spawned') get().ensureTopTaskPolling?.()
            break
          case 'yolo_mode_changed': {
            // 权限是进程级实时状态，包括加载期间缓冲的广播，排除历史记录。
            if (historyReplayActive()) break
            const hasPermission = applyModeFlags(set, fields)
            // 实时 Normal 是明确选择。保留它，避免下一次恢复又带上旧的 Always。
            if (hasPermission) {
              const s = get()
              if (currentRuntime(s)?.capabilities.sessionModes) {
                const scope = workspaceScope(s)
                const prev = s.runtimeModeSnapshot?.scope === scope ? s.runtimeModeSnapshot : undefined
                set({
                  runtimeModeRevision: (s.runtimeModeRevision ?? 0) + 1,
                  runtimeModeSnapshot: { ...prev, scope, permission: permissionModeId(permissionOf(s)) },
                })
              }
              if (!s.guestIdentity) {
                bumpReseedGen()
                persistConfirmedPermission({ permissionMode: s.permissionMode })
              }
            }
            break
          }
          case 'current_mode_update': {
            // 多会话归属已由分发层统一处理（events/sessionNotif.ts）。
            const flags = sessionModesPatch(get, fields)
            if (flags) set(flags)
            break
          }
          case 'task_backgrounded':
            handleTaskBackgrounded(get, set, fields)
            // 后台任务行出现 → 让轮询跑起来，否则它的终态没有收口来源。
            get().ensureTopTaskPolling?.()
            refreshTaskRoster(get())
            break
          case 'background_tasks':
            // 多会话归属已由分发层统一处理（events/sessionNotif.ts）。
            handleBackgroundTasks(get, set, fields)
            get().ensureTopTaskPolling?.()
            // 快照可能先于/晚于 task_backgrounded 到达；闸门保证单飞，
            // 第二次刷新会顺带兜住 census 文件的落盘延迟。
            get().refreshSessions?.()
            break
          case 'task_completed':
            handleTaskCompleted(get, set, fields)
            refreshTaskRoster(get())
            break
          case 'monitor_event': {
            // Stdout accumulation for BOTH live rows (bgTaskIndex) and
            // history-replay display rows (no index — match by taskId
            // over entries so replayed tasks keep their log inline).
            const task = taskEventFields(fields)
            if (!task || (task.sessionId && task.sessionId !== get().sessionId)) break
            const { taskId } = task
            const text =
              (typeof fields.event_text === 'string' && fields.event_text) ||
              (typeof fields.eventText === 'string' && fields.eventText) ||
              ''
            if (!text) break
            const entryId = get().bgTaskIndex[taskId]
            const eid =
              entryId ??
              get().entries.find(
                (e) => e.kind === 'bg_task' && e.taskId === taskId,
              )?.id
            if (!eid) break
            set({
              entries: get().entries.map((e) =>
                e.id === eid && e.kind === 'bg_task'
                  ? {
                      ...e,
                      output: (e.output ?? '') + text,
                      // Keep a short tail on the row detail for glanceability.
                      detail:
                        text.trim().split('\n').filter(Boolean).slice(-1)[0] ||
                        e.detail,
                    }
                  : e,
              ),
            })
            break
          }
          case 'response_started': {
            // A new LLM response started — finish any in-flight thought.
            // First token hasn't arrived yet: wait window (TUI
            // Waiting(Model) until stream_start).
            const sealed = sealThought(get())
            set({ ...sealed, phaseText: 'Waiting for response…' })
            break
          }
          case 'reasoning_completed':
            set({ phaseText: 'Waiting for response…' })
            break
          case 'auto_compact_started':
          case 'auto_compact_completed':
          case 'auto_compact_failed':
          case 'auto_compact_cancelled': {
            const state = get()
            const live = ev.msgSeq == null && !!ev.sessionId && ev.sessionId === state.sessionId
            // Older hosts omitted reason on the native terminal.
            const manual = fields.reason === 'manual' || (live && !!state.compaction && !fields.reason)
            const prefix = manual ? '' : '自动'
            if (tag === 'auto_compact_started') {
              const pct = fields.percentage
              appendEntry(set, { kind: 'session_event', streaming: false,
                text: `${prefix}压缩上下文…${pct == null ? '' : ` (${pct}%)`}` })
              if (live && ev.sessionId) {
                set({ compactWindow: { before: state.usage }, phaseText: 'Compacting…', ...(manual ? {
                  // Once accepted, only a terminal or reconnect snapshot can settle this operation.
                  compaction: { sessionId: ev.sessionId }, statusText: '正在压缩上下文…',
                } : {}) })
              }
              break
            }
            const completed = tag === 'auto_compact_completed'
            if (live && completed) {
              set({ runtimeModelRevision: (state.runtimeModelRevision ?? 0) + 1, sessionStatus: undefined,
                compactWindow: undefined,
                ...(!state.compactWindow || state.usage === state.compactWindow.before ? { usage: { size: state.usage?.size } } : {}) })
            }
            const failed = tag === 'auto_compact_failed'
            const before = fields.tokens_before ?? fields.tokensBefore
            const after = fields.tokens_after ?? fields.tokensAfter
            const elapsed = fields.elapsed_ms ?? fields.elapsedMs
            let text = completed ? '压缩完成' : failed ? `压缩失败：${String(fields.error ?? '未知错误')}` : '压缩已取消'
            if (completed) {
              if (typeof after === 'number' && after > 0) {
                const from = typeof before === 'number' && before > 0 ? `${fmtTok(before)} → ` : ''
                text += `: ${from}${fmtTok(after)} tokens`
              }
              if (typeof elapsed === 'number' && elapsed >= 0) text += ` (${(elapsed / 1000).toFixed(1)}s)`
            }
            appendEntry(set, { kind: 'session_event', text: prefix + text, warning: failed })
            // History is display-only. An automatic compaction resumes its prompt.
            if (!live) break
            if (manual) {
              set({ compaction: undefined, phaseText: '就绪', statusText: completed ? '上下文已压缩' : text })
            } else {
              set({ phaseText: 'Waiting for response…' })
            }
            if (completed) void get().refreshSessionStats?.('correct')
            break
          }
          case 'auto_continue_completed': {
            const tokens = fields.total_tokens as number | undefined
            appendEntry(set, {
              kind: 'session_event',
              text: `继续生成${tokens != null ? ` (共 ${tokens} tokens)` : ''}`,
            })
            break
          }
          case 'session_ended': {
            // grok 1.0.89 adds this kind (the session is gone: closed by
            // another client, agent teardown, or an ended relay session).
            // The payload carries one field; accept the likely spellings
            // and always leave a scrollback line so the view does not look
            // live after the agent stopped.
            const reason =
              (typeof fields.reason === 'string' && fields.reason) ||
              (typeof fields.message === 'string' && fields.message) ||
              (typeof fields.summary === 'string' && fields.summary) ||
              ''
            appendEntry(set, {
              kind: 'session_event',
              text: reason ? `会话已结束：${reason}` : '会话已结束',
            })
            break
          }
          case 'image_compressed':
            appendEntry(set, {
              kind: 'session_event',
              text: `图片已压缩${fields.message ? `: ${String(fields.message)}` : ''}`,
            })
            break
    default:
      return false
  }
  return true
}
