import type { AcpEvent } from '../../../api/types'
import { interactionKind } from '../../../api/interaction'
import type { ChatState, SetState } from '../types'
import { runtime } from '../globals'
import {
  partitionPendingRequests, resolvedPatch,
  syncPendingForSession, unifiedResponse,
} from '../pending'
import { appendEntry } from '../entries'
import { loadHistoryWithTaskProbe } from '../loadHistory'
import { markPlanExitApproved } from '../modePersist'
import { isPlanPermissionSignal } from '../modeView'
export function handleSessionCtrlEvent(
  set: SetState,
  get: () => ChatState,
  ev: AcpEvent,
): boolean {
  switch (ev.type) {
      case 'task_lifecycle': {
        // 多会话广播（host withSid 约定）：非当前会话的任务回放行忽略
        // （缺 sid = 本会话历史回放，照常通过）。
        if (ev.sessionId && ev.sessionId !== get().sessionId) break
        if (ev.kind === 'completed' && ev.taskId && get().historyLoading && !get().historyLoadingMore) {
          const state = get()
          set({ topTasks: state.topTasks.filter(task => task.taskId !== ev.taskId),
            activityFinished: new Set(state.activityFinished).add(ev.taskId) })
        }
        // History replay renders stored task lifecycle events with the
        // SAME look as live bg_task rows — but the entry is NOT captured
        // into the task system: no bgTaskIndex entry, never running, no
        // kill button, no ⠋N / running-bar membership. The live running
        // set is the agent's registry, prefilled at resume
        // (prefetchRunningTasks → syncLiveTasks).
        appendEntry(set, {
          kind: 'bg_task',
          title: ev.title,
          status: ev.kind === 'started' ? 'started' : ev.failed ? 'failed' : 'completed',
          running: false,
          taskId: ev.taskId,
          command: ev.command,
          isMonitor: ev.isMonitor,
          output: ev.output,
          finishedAt: Date.now(),
        })
        break
      }
      case 'client_request': {
        const s = get()
        if (ev.msgSeq != null || !s.sessionId || (ev.sessionId && ev.sessionId !== s.sessionId) ||
          (ev.hostId && ev.hostId !== s.hostId)) break
        if (s.guestIdentity) {
          void s.refreshGuestStatus()
          break
        }
        if (ev.gapReplay) {
          void syncPendingForSession(s.sessionId, get, set, runtime.sessionSwitchGen)
          break
        }
        // Only untagged live requests from pre-v7 hosts can inherit a view.
        if (!ev.sessionId && (ev.interactionKind || unifiedResponse(s))) break
        const row = { ...ev, sessionId: ev.sessionId ?? s.sessionId }
        const cards = partitionPendingRequests([...s.pending, ...s.xaiRequests, row], s.sessionId, s)
        if (cards.unsupported.length) {
          if (!ev.interactionKind && !unifiedResponse(s) && ev.method?.startsWith('x.ai/')) {
            void s.respondXai(ev.requestId, undefined, `前端不支持方法 ${ev.method}`)
          } else {
            appendEntry(set, { kind: 'error', text: '无法显示当前交互请求，请检查运行时版本' })
          }
        }
        set({ pending: cards.pending, xaiRequests: cards.xaiRequests })
        break
      }
      case 'client_request_resolved': {
        if (ev.msgSeq != null || (ev.sessionId && ev.sessionId !== get().sessionId) || (ev.hostId && ev.hostId !== get().hostId)) break
        // 访客：没有卡片可收，但状态行要从「在等管理员」收回。host 侧超时 /
        // 管理员应答都会走到这里，比 5s 轮询更及时。
        if (get().guestIdentity) {
          if (!ev.sessionId || ev.sessionId === get().sessionId) {
            void get().refreshGuestStatus()
          }
          break
        }
        // Multi-tab: another client (or this tab, or host timeout) settled
        // the request — drop the matching card. Idempotent when we already
        // cleared locally after respondPermission / respondXai.
        const rid = ev.requestId
        if (!rid) break
        const s = get()
        if (unifiedResponse(s) && (!ev.sessionId || !ev.receivedAt)) break
        const card = s.xaiRequests.find((p) => p.requestId === rid && (!ev.receivedAt || !p.receivedAt || p.receivedAt === ev.receivedAt))
        const outcome =
          ev.outcome ||
          (ev.result && typeof ev.result.outcome === 'string' ? ev.result.outcome : undefined)
        const cancelled =
          ev.cancelled === true ||
          outcome === 'cancelled' ||
          (typeof ev.error === 'string' && ev.error.length > 0)
        const leavePlan = !!card && interactionKind(card) === 'plan' && !cancelled
        set({
          ...resolvedPatch(s, rid, ev.receivedAt),
          ...(leavePlan
            ? {
                planMode: false,
                ...(isPlanPermissionSignal(s.permissionMode)
                  ? { permissionMode: undefined }
                  : {}),
              }
            : {}),
        })
        if (leavePlan) markPlanExitApproved()
        break
      }
      case 'session_load_started': {
        // Multi-tab: another client is calling agent session/load for this
        // session. Agent will replay the full conversation on the shared
        // SSE bus. The initiator already has historyLoading (HTTP rebuild);
        // peers must arm the same gate or replay chunks APPEND onto the
        // existing scrollback (doubled timeline).
        const sid = ev.sessionId
        if (!sid || sid !== get().sessionId) break
        if (get().historyLoading) {
          // We are the initiator (continueSession / loadHistory already
          // running) — leave peerSessionLoad unset so finished is ignored.
          break
        }
        runtime.peerSessionLoadSid = sid
        // Drop gate only — loadHistory on finished clears/rebuilds entries.
        // statusText so the peer tab shows a brief loading cue.
        set({
          historyLoading: true,
          phaseText: '另一窗口正在重放会话，同步中…',
        })
        break
      }
      case 'session_load_finished': {
        const sid = ev.sessionId
        if (!sid) break
        // Only the peer path rebuilds here. Initiator finishes via its own
        // continueSession → loadHistory chain and never set runtime.peerSessionLoadSid.
        if (runtime.peerSessionLoadSid !== sid) break
        runtime.peerSessionLoadSid = null
        if (get().sessionId !== sid) {
          // User navigated away mid-load — drop the gate and leave the
          // new session alone.
          if (get().historyLoading) set({ historyLoading: false })
          break
        }
        const cwd = (typeof ev.cwd === 'string' && ev.cwd) || get().cwd || ''
        if (ev.ok === false) {
          // Load failed on the other tab — just unstick the gate; keep
          // whatever scrollback we still have (historyLoading may have
          // blocked live events but we did not clear entries).
          set({
            historyLoading: false,
            phaseText: '会话重放失败，保持当前视图',
          })
          break
        }
        if (!cwd) {
          set({ historyLoading: false, phaseText: '会话重放完成' })
          break
        }
        // Rebuild from HTTP history (same path as continueSession). loadHistory
        // sets historyLoading again and replaces entries wholesale. 同一条
        // 重建路径要带任务探活（见 loadHistoryWithTaskProbe）。
        void loadHistoryWithTaskProbe(get, sid, cwd).then(() => {
          if (get().sessionId !== sid) return
          void syncPendingForSession(sid, get, set, runtime.sessionSwitchGen)
        })
        break
      }
      // ── x.ai/* extension notifications ────────────────────────────
    default:
      return false
  }
  return true
}
