import { sessionGroupKey } from './historyGroups'
import { useChatStore } from './chat'
import { canRespond } from './chat/pending'
import { currentRuntime } from './chat/runtimes'
import { sameInteraction } from '../api/interaction'
import type { AskQuestion } from '../api/types/events'
import { completedSessionIds } from './chat/sessionCompletion'
import { transport } from '../api/client'
import { pushToast } from './toast'
import { ensureUiSettings, notificationsSettings, onUiSettingsReady } from './settings'
import { shouldNotify, systemNotify } from './notifyConfig'

/**
 * FE-side replica of the TUI notification + title rails:
 *
 *  - events approval_required / task_complete fire system notifications;
 *    turn_complete fires from the `sessions` busy→idle subscription below
 *    (data layer: noteSessionCompleted), gated by the same config.
 *  - document.title is a fixed state badge + "Agents Harness" suffix,
 *    derived from the session-list states (same buckets as the sidebar):
 *    [N 待处理] / [N 思考中] / [N 已完成] / [空闲] — highest-priority
 *    non-empty state only, so the title stays stable instead of
 *    animating on every turn event.
 *
 * All gated by [ui.notifications] condition/events from config.toml.
 */

let inited = false
/** Last approval request we already notified about (dedup per request). */
let notifiedApprovalReq: string | undefined
/** bg_task entry ids that were running on the previous snapshot. */
let runningTasks = new Set<string>()

export function initUiNotifications(): void {
  if (inited) return
  inited = true
  // hub 模式下、host 选定之前的 settings 预取只会被 setHost 的 abort 风暴
  // 取消（实测每次加载两次 ERR_ABORTED）。selectHost 之后一定会以新 host
  // 为准重读并触发 onUiSettingsReady，所以这里只在 local 模式或已有 host
  // 时预热。
  if (
    transport.getConnectionMode() !== 'hub' ||
    useChatStore.getState().selectedHostId
  ) {
    void ensureUiSettings()
  }
  startTitleManager()

  // Host issues a new ID only after progress and another full quiet period.
  const notifiedStalls = new Set<string>()
  useChatStore.subscribe((s, prev) => {
    // A direct connection may receive the roster before hello identifies the host.
    if (!s.hostId || s.guestIdentity || (s.sessions === prev.sessions && s.hostId === prev.hostId)) return
    for (const { sessionId, stallId } of s.sessions) {
      if (!stallId || notifiedStalls.has(stallId)) continue
      queueMicrotask(() => {
        const live = useChatStore.getState()
        if (live.guestIdentity || live.hostId !== s.hostId || notifiedStalls.has(stallId)) return
        const row = live.sessions.find(item => item.sessionId === sessionId)
        if (row?.stallId !== stallId) return
        if (notifiedStalls.size >= 256) notifiedStalls.delete(notifiedStalls.values().next().value!)
        notifiedStalls.add(stallId)
        const title = row.title || sessionId.slice(0, 12)
        const open = () => {
          const state = useChatStore.getState()
          if (!state.guestIdentity && state.hostId === s.hostId && state.sessionId !== sessionId &&
            state.sessions.some(item => item.sessionId === sessionId && item.stallId === stallId)) {
            void state.continueSession(sessionId, row.cwd || '')
          }
        }
        if (notificationsSettings().method === 'none') return
        const notify = shouldNotify('turn_stalled')
        if (notify && systemNotify('会话可能已停滞', title + ' · 已 5 分钟没有新进展', { tag: stallId, open })) return
        if (notify || (live.sessionId !== sessionId && shouldNotify('turn_stalled', true))) {
          pushToast('「' + title + '」已 5 分钟没有新进展', { type: 'warning' })
        }
      })
    }
  })

  // ── approval_required: a permission request just appeared ─────────
  useChatStore.subscribe((s, prev) => {
    if (s.pending === prev.pending && s.xaiRequests === prev.xaiRequests) return
    const req = s.pending[0] ?? s.xaiRequests.find(r => r.interactionKind === 'permission')
    if (!req || !canRespond(s)) return
    const identity = JSON.stringify([s.hostId, req.sessionId, req.requestId, req.receivedAt])
    if (identity === notifiedApprovalReq || !shouldNotify('approval_required')) return
    notifiedApprovalReq = identity
    const runtime = currentRuntime(s)
    const title = `${runtime?.name || 'Agent'} 需要审批`
    const questions = req.params?.questions as AskQuestion[] | undefined
    const opts = (req.params?.options ?? questions?.[0]?.options) as { name?: string; label?: string }[] | undefined
    const body = opts?.slice(0, 2).map(o => o.name || o.label).filter(Boolean).join(' / ') || '请查看待审批请求'
    // Defer the set: we're inside the store's own subscribe dispatch.
    queueMicrotask(() => {
      const live = useChatStore.getState()
      if (live.hostId !== s.hostId || !canRespond(live) ||
        ![...live.pending, ...live.xaiRequests].some(row => sameInteraction(row, req))) return
      if (!systemNotify(title, body)) pushToast(`🔔 ${title}`)
    })
  })

  // ── turn completion: sessions 行的 busy true → false ──────────────
  // 完成提醒的唯一订阅点：任何写 `sessions` 的路径（roster 行级补丁 /
  // 会话列表全量刷新 / 轮询）都会换一个新数组，这里统一判定"跑完了"。
  // 数据层记录由 noteSessionCompleted 负责（当前会话不记录）。
  useChatStore.subscribe((s, prev) => {
    if (s.sessions === prev.sessions || s.hostId !== prev.hostId) return
    const ids = completedSessionIds(prev.sessions, s.sessions)
    if (ids.length === 0) return
    // 通知会写 completedNotices（同一次 set 的后续状态），不能在 store
    // 派发过程中同步重入——推到微任务里执行。
    queueMicrotask(() => {
      const st = useChatStore.getState()
      if (st.hostId !== s.hostId) return
      for (const id of ids) st.noteSessionCompleted(id)
    })
  })

  // ── task_complete: a background task left the running set ─────────
  useChatStore.subscribe((s) => {
    const now = new Set<string>()
    for (const e of s.entries) {
      if (e.kind === 'bg_task' && (e.status === 'started' || e.running)) {
        now.add(e.id)
      }
    }
    for (const id of runningTasks) {
      if (now.has(id)) continue
      const entry = s.entries.find((e) => e.id === id)
      if (!entry || entry.kind !== 'bg_task') continue
      const done = entry.status === 'completed' || entry.status === 'failed'
      if (!done || !shouldNotify('task_complete')) continue
      const failed = entry.status === 'failed'
      const title = entry.title || entry.command || `Task ${id.slice(0, 8)}`
      queueMicrotask(() => {
        if (!systemNotify(failed ? '后台任务失败' : '后台任务完成', title)) {
          pushToast(`🔔 后台任务${failed ? '失败' : '完成'}：${title}`)
        }
      })
    }
    runningTasks = now
  })
}

// ── document.title（统一状态标题）────────────────────────────────────
// 固定格式：`[状态] Agents Harness`，状态只取优先级最高的一个：
//   待处理（会话 awaiting：审批/提问挂起）> 思考中（会话 active +
//   后台任务运行中 + 本端 busy 兜底）> 已完成（别的会话跑完待查看，
//   即侧边栏 ✓ 对勾）> 空闲（全零）。
// 不再有 spinner / statusText / 会话名等逐事件变化的拼接，标题只在
// 状态档位切换时更新，[ui.notifications.title.enabled=false] 时回退
// 到页面原始标题。

const TITLE_SUFFIX = 'Agents Harness'

function startTitleManager(): void {
  const base = document.title || 'Grok'
  let last: string | null = null

  const render = () => {
    const st = useChatStore.getState()
    const notif = notificationsSettings()
    const titleCfg =
      notif.title && typeof notif.title === 'object'
        ? (notif.title as Record<string, unknown>)
        : {}
    if (titleCfg.enabled === false) {
      if (document.title !== base) document.title = base
      return
    }
    // 与侧边栏 sessionGroupKey 同口径统计会话列表状态。
    let pending = 0
    let thinking = 0
    let selfCounted = false
    for (const s of st.sessions) {
      const group = sessionGroupKey(s)
      if (group === 'idle') continue
      if (group === 'awaiting' || s.stallId) pending++
      else thinking++
      if (s.sessionId === st.sessionId) selfCounted = true
    }
    // 名册还没反映新回合时兜底。已有后台任务的会话只计一次。
    if (st.conn === 'busy' && !selfCounted) thinking++
    // 当前会话完成时不写记录；这里排除 st.sessionId 只是兜底，避免旧
    // 状态或竞态让标题显示 "[1 已完成]"。
    const completed = Object.keys(st.completedNotices).filter(
      (id) => id !== st.sessionId,
    ).length

    const prefix =
      pending > 0
        ? `[${pending} 待处理]`
        : thinking > 0
          ? `[${thinking} 思考中]`
          : completed > 0
            ? `[${completed} 已完成]`
            : '[空闲]'
    const next = `${prefix} ${TITLE_SUFFIX}`
    if (next !== last) {
      document.title = next
      last = next
    }
  }

  useChatStore.subscribe(() => render())
  render()
  onUiSettingsReady(render)
}
