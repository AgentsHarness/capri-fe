import { sessionGroupKey } from './historyGroups'
import { useChatStore } from './chat'
import { canRespond } from './chat/pending'
import { currentRuntime } from './chat/runtimes'
import { sameInteraction } from '../api/interaction'
import type { AcpEvent, PendingReq } from '../api/types'
import { completedSessionIds } from './chat/sessionCompletion'
import { transport } from '../api/client'
import { ensureUiSettings, notificationsSettings, onUiSettingsReady } from './settings'
import {
  shouldBrowserNotify,
  syncNotifyPrefsFromHub,
  systemNotify,
} from './notifyConfig'
import {
  appendChunkTurnPrompt,
  clientRequestTitleSuffix,
  closeChunkTurnPrompt,
  describeClientRequest,
  formatNotifyBody,
  formatNotifyContext,
  recordLocalTurnPrompt,
  resolveRecordedTurnPrompt,
  secondaryPromptOrSession,
  truncateNotifyText,
} from './notifyFormat'

/**
 * 浏览器通知与标签页状态标题总控：
 *
 *  - 与 Hub ntfy 共用同一套设置（`notifyConfig`：`browserEnabled` +
 *    `skipWhenViewing` + `events`），覆盖审批/提问、回合完成、执行错误、
 *    后台任务与会话停滞；
 *  - 实时事件流（`transport.onEvent`）提供精确的每轮 `promptText` /
 *    `promptId` 以及后台会话的审批、错误和任务终态；
 *  - `document.title` 仍按侧边栏同口径展示最高优先级状态：
 *    [N 待处理] / [N 思考中] / [N 已完成] / [空闲]。
 */

let inited = false
/** 短期去重窗口（跨 turn_completed/done、error/turn_completed、event/store 双路径）。 */
const dedupUntil = new Map<string, number>()
const DEDUP_CAP = 512
/** bg_task entry ids that were running on the previous snapshot. */
let runningTasks = new Set<string>()
/** 上一次尝试从 Hub 同步通知配置的连接标识，避免重复拉取。 */
let syncedHubKey = ''

function seenRecent(key: string, ttlMs: number, now = Date.now()): boolean {
  if (!key) return false
  const exp = dedupUntil.get(key)
  if (exp != null && now < exp) return true
  if (dedupUntil.size >= DEDUP_CAP) {
    for (const [k, v] of dedupUntil) {
      if (now >= v) dedupUntil.delete(k)
    }
    if (dedupUntil.size >= DEDUP_CAP) dedupUntil.clear()
  }
  dedupUntil.set(key, now + ttlMs)
  return false
}

function markRecent(key: string, ttlMs: number, now = Date.now()): void {
  if (!key) return
  dedupUntil.set(key, now + ttlMs)
}

function hostKeyOf(hostId?: string): string {
  return hostId || 'local'
}

function sessionMetaFor(sessionId: string | undefined): { title: string; cwd: string } {
  const st = useChatStore.getState()
  if (!sessionId) {
    return { title: st.sessionTitle || '', cwd: st.cwd || '' }
  }
  const row = st.sessions.find((item) => item.sessionId === sessionId)
    ?? st.workspaces.flatMap((g) => g.sessions).find((item) => item.sessionId === sessionId)
  const title = row?.title || (sessionId === st.sessionId ? st.sessionTitle || '' : '')
  const cwd = row?.cwd || (sessionId === st.sessionId ? st.cwd || '' : '')
  return { title, cwd }
}

function contextLabelFor(hostId: string | undefined, cwd: string | undefined): string {
  const st = useChatStore.getState()
  let hostName: string | undefined
  if (st.mode === 'hub') {
    const id = hostId || st.selectedHostId || st.hostId
    hostName = st.hosts.find((h) => h.hostId === id)?.hostName || id
  }
  const runtime = currentRuntime(st)
  return formatNotifyContext({
    hostName,
    cwd,
    fallback: runtime?.name || 'Capri',
  })
}

function openSessionAction(
  hostId: string | undefined,
  sessionId: string | undefined,
  cwd: string,
): (() => void) | undefined {
  if (!sessionId) return undefined
  return () => {
    const live = useChatStore.getState()
    if (live.guestIdentity) return
    if (hostId && live.hostId && live.hostId !== hostId) return
    if (live.sessionId !== sessionId) {
      void live.continueSession(sessionId, cwd)
    }
  }
}

function currentSessionUserPrompt(sessionId: string | undefined, promptId?: string): string {
  const st = useChatStore.getState()
  if (!sessionId || sessionId !== st.sessionId) return ''
  const pid = (promptId ?? '').trim()
  if (pid) {
    for (let i = st.entries.length - 1; i >= 0; i--) {
      const e = st.entries[i]
      if (e.kind === 'user' && (e.promptId === pid || e.id === pid)) {
        return truncateNotifyText(e.text)
      }
    }
    return ''
  }
  for (let i = st.entries.length - 1; i >= 0; i--) {
    const e = st.entries[i]
    if (e.kind === 'user' && e.text) return truncateNotifyText(e.text)
  }
  return ''
}

function resolveTurnPrompt(
  hostId: string | undefined,
  sessionId: string | undefined,
  promptId: string | undefined,
  wirePromptText?: string,
): string {
  const direct = truncateNotifyText(wirePromptText)
  if (direct) return direct
  const recorded = resolveRecordedTurnPrompt(hostId, sessionId, promptId)
  if (recorded) return recorded
  return currentSessionUserPrompt(sessionId, promptId)
}

function notifyClientRequest(req: {
  hostId?: string
  sessionId?: string
  requestId?: string
  interactionKind?: string
  params?: Record<string, unknown>
}): void {
  const st = useChatStore.getState()
  if (!canRespond(st)) return
  const hostId = req.hostId || st.hostId
  const sid = req.sessionId || st.sessionId
  const reqKey = req.requestId ? `req:${hostKeyOf(hostId)}\0${sid ?? ''}\0${req.requestId}` : ''
  if (reqKey && seenRecent(reqKey, 10 * 60_000)) return
  if (!shouldBrowserNotify('approvalRequired', { viewingThisSession: !!sid && sid === st.sessionId })) {
    return
  }
  const { title: sessionTitle, cwd } = sessionMetaFor(sid)
  const ctx = contextLabelFor(hostId, cwd)
  const title = `${ctx} ${clientRequestTitleSuffix(req.interactionKind)}`
  const detail = describeClientRequest(req.interactionKind, req.params)
  const turnPrompt = resolveRecordedTurnPrompt(hostId, sid) || currentSessionUserPrompt(sid)
  const secondary = secondaryPromptOrSession(turnPrompt, sessionTitle)
  const body = formatNotifyBody(detail, secondary.prefix, secondary.text)
  systemNotify(title, body, {
    tag: req.requestId ? `req:${req.requestId}` : undefined,
    open: openSessionAction(hostId, sid, cwd),
  })
}

function handleLiveNotifyEvent(ev: AcpEvent): void {
  const st = useChatStore.getState()
  if (st.guestIdentity) return
  if ((ev as { msgSeq?: number }).msgSeq != null || (ev as { gapReplay?: boolean }).gapReplay) {
    return
  }
  const hostId = (ev as { hostId?: string }).hostId || st.hostId

  switch (ev.type) {
    case 'user_chunk': {
      if (ev.hideFromScrollback) return
      const sid = ev.sessionId || st.sessionId
      const meta = ev.meta && typeof ev.meta === 'object' ? (ev.meta as Record<string, unknown>) : undefined
      const pid = ev.promptId
        || (typeof meta?.promptId === 'string' ? meta.promptId : undefined)
        || (typeof meta?.prompt_id === 'string' ? meta.prompt_id : undefined)
      const text = (ev.displayText && ev.displayText.trim()) || ev.text
      appendChunkTurnPrompt(hostId, sid, pid, text)
      return
    }

    case 'client_request': {
      notifyClientRequest({
        hostId,
        sessionId: ev.sessionId,
        requestId: ev.requestId,
        interactionKind: ev.interactionKind,
        params: ev.params as Record<string, unknown> | undefined,
      })
      return
    }

    case 'turn_completed':
    case 'done': {
      const sid = ev.sessionId || st.sessionId
      const upd = ev.type === 'turn_completed' ? ev.update : undefined
      const meta = ev.meta && typeof ev.meta === 'object' ? (ev.meta as Record<string, unknown>) : undefined
      const promptId = ev.promptId
        || (typeof upd?.prompt_id === 'string' ? upd.prompt_id : undefined)
        || (typeof meta?.promptId === 'string' ? meta.promptId : undefined)
      const wirePromptText = ev.promptText
      closeChunkTurnPrompt(hostId, sid)
      if (wirePromptText && sid) {
        recordLocalTurnPrompt(hostId, sid, promptId, wirePromptText, true)
      }
      const stopReason = (
        ev.stopReason
        || (typeof upd?.stop_reason === 'string' ? upd.stop_reason : '')
      ).toLowerCase()
      if (
        stopReason === 'cancelled' ||
        stopReason === 'canceled' ||
        stopReason === 'abort' ||
        stopReason === 'aborted'
      ) {
        return
      }
      const agentResult = (ev.type === 'turn_completed' ? ev.agentResult : undefined)
        || (typeof upd?.agent_result === 'string' ? upd.agent_result : undefined)
      const hk = hostKeyOf(hostId)
      const turnPrompt = resolveTurnPrompt(hostId, sid, promptId, wirePromptText)
      const { title: sessionTitle, cwd } = sessionMetaFor(sid)
      const ctx = contextLabelFor(hostId, cwd)
      const viewingThisSession = !!sid && sid === st.sessionId

      const isErr = stopReason === 'error' || stopReason === 'failed' || stopReason === 'rate_limit'
      if (isErr) {
        if (seenRecent(`err-s:${hk}\0${sid ?? ''}`, 5_000)) return
        if (promptId && seenRecent(`turn:${hk}\0${sid ?? ''}\0${promptId}`, 10 * 60_000)) return
        if (!shouldBrowserNotify('error', { viewingThisSession })) return
        const detail = agentResult || `执行异常结束（${stopReason}）`
        const secondary = secondaryPromptOrSession(turnPrompt, sessionTitle)
        systemNotify(
          `${ctx} 执行出错`,
          formatNotifyBody(detail, secondary.prefix, secondary.text),
          {
            tag: promptId ? `err:${promptId}` : undefined,
            open: openSessionAction(hostId, sid, cwd),
          },
        )
        return
      }

      if (promptId) {
        if (seenRecent(`turn:${hk}\0${sid ?? ''}\0${promptId}`, 10 * 60_000)) return
        markRecent(`turn-s:${hk}\0${sid ?? ''}`, 5_000)
      } else if (seenRecent(`turn-s:${hk}\0${sid ?? ''}`, 5_000)) {
        return
      }
      if (!shouldBrowserNotify('turnComplete', { viewingThisSession })) return
      const primary = turnPrompt || agentResult || '回合已完成'
      systemNotify(
        `${ctx} 已完成`,
        formatNotifyBody(primary, '会话：', sessionTitle),
        {
          tag: promptId ? `turn:${promptId}` : undefined,
          open: openSessionAction(hostId, sid, cwd),
        },
      )
      return
    }

    case 'error': {
      const sid = ev.sessionId
      const hk = hostKeyOf(hostId)
      const message = truncateNotifyText(ev.message || 'Agent 发生错误')
      if (seenRecent(`err:${hk}\0${sid ?? ''}\0${message}`, 10_000)) return
      markRecent(`err-s:${hk}\0${sid ?? ''}`, 5_000)
      if (!shouldBrowserNotify('error', { viewingThisSession: !!sid && sid === st.sessionId })) {
        return
      }
      const { title: sessionTitle, cwd } = sessionMetaFor(sid)
      const ctx = contextLabelFor(hostId, cwd)
      const turnPrompt = resolveTurnPrompt(hostId, sid, ev.promptId)
      const secondary = secondaryPromptOrSession(turnPrompt, sessionTitle)
      systemNotify(
        `${ctx} 执行出错`,
        formatNotifyBody(message, secondary.prefix, secondary.text),
        { open: openSessionAction(hostId, sid, cwd) },
      )
      return
    }

    case 'task_completed': {
      const sid = ev.sessionId || st.sessionId
      const raw = ev as unknown as Record<string, unknown>
      const upd = ev.update as Record<string, unknown> | undefined
      const taskId = (typeof raw.taskId === 'string' ? raw.taskId : undefined)
        || (typeof upd?.task_id === 'string' ? upd.task_id : undefined)
        || (typeof upd?.id === 'string' ? upd.id : undefined)
      const hk = hostKeyOf(hostId)
      if (taskId && seenRecent(`task:${hk}\0${sid ?? ''}\0${taskId}`, 10 * 60_000)) return
      if (!shouldBrowserNotify('taskComplete', { viewingThisSession: !!sid && sid === st.sessionId })) {
        return
      }
      const failed = raw.failed === true
        || upd?.failed === true
        || (typeof upd?.status === 'string' && upd.status.toLowerCase() === 'failed')
      const detail = (typeof raw.title === 'string' ? raw.title : undefined)
        || (typeof upd?.title === 'string' ? upd.title : undefined)
        || (typeof raw.command === 'string' ? raw.command : undefined)
        || (typeof upd?.command === 'string' ? upd.command : undefined)
        || '请查看任务输出'
      const { title: sessionTitle, cwd } = sessionMetaFor(sid)
      const ctx = contextLabelFor(hostId, cwd)
      systemNotify(
        `${ctx} ${failed ? '后台任务失败' : '后台任务完成'}`,
        formatNotifyBody(detail, '会话：', sessionTitle),
        {
          tag: taskId ? `task:${taskId}` : undefined,
          open: openSessionAction(hostId, sid, cwd),
        },
      )
      return
    }
  }
}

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

  // Hub 模式下自动拉取一次共享通知设置，让浏览器端立即与账号配置对齐。
  const maybeSyncHubNotify = () => {
    const st = useChatStore.getState()
    if (st.mode !== 'hub' || st.guestIdentity) {
      syncedHubKey = ''
      return
    }
    const key = st.hostId || st.selectedHostId || (st.hosts.length > 0 ? 'hub' : '')
    if (!key || syncedHubKey) return
    syncedHubKey = key
    void syncNotifyPrefsFromHub(() => transport.getNotifications())
  }
  maybeSyncHubNotify()
  useChatStore.subscribe(maybeSyncHubNotify)

  // 实时事件统一入口（覆盖所有会话的回合完成、审批/提问、错误、后台任务）。
  transport.onEvent(handleLiveNotifyEvent)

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
        const row = live.sessions.find((item) => item.sessionId === sessionId)
        if (row?.stallId !== stallId) return
        if (notifiedStalls.size >= 256) notifiedStalls.delete(notifiedStalls.values().next().value!)
        notifiedStalls.add(stallId)
        const open = () => {
          const state = useChatStore.getState()
          if (!state.guestIdentity && state.hostId === s.hostId && state.sessionId !== sessionId &&
            state.sessions.some((item) => item.sessionId === sessionId && item.stallId === stallId)) {
            void state.continueSession(sessionId, row.cwd || '')
          }
        }
        if (!shouldBrowserNotify('error', { viewingThisSession: live.sessionId === sessionId })) return
        const ctx = contextLabelFor(s.hostId, row.cwd)
        const sessionTitle = row.title || sessionId.slice(0, 12)
        systemNotify(
          `${ctx} 可能已停滞`,
          formatNotifyBody('已 5 分钟没有新进展', '会话：', sessionTitle),
          { tag: stallId, open },
        )
      })
    }
  })

  // ── approval_required fallback: status 快照恢复出来的待处理审批/提问 ──
  useChatStore.subscribe((s, prev) => {
    if (s.pending === prev.pending && s.xaiRequests === prev.xaiRequests) return
    const req: PendingReq | undefined = s.pending[0] ?? s.xaiRequests[0]
    if (!req || !canRespond(s)) return
    queueMicrotask(() => {
      const live = useChatStore.getState()
      if (live.hostId !== s.hostId || !canRespond(live) ||
        ![...live.pending, ...live.xaiRequests].some((row) => sameInteraction(row, req))) return
      notifyClientRequest({
        hostId: s.hostId,
        sessionId: req.sessionId,
        requestId: req.requestId,
        interactionKind: req.interactionKind,
        params: req.params as Record<string, unknown> | undefined,
      })
    })
  })

  // ── turn completion: sessions 行的 busy true → false ──────────────
  // 侧边栏 ✓ 对勾与标签页 [N 已完成] 的唯一订阅点。
  useChatStore.subscribe((s, prev) => {
    if (s.sessions === prev.sessions || s.hostId !== prev.hostId) return
    const ids = completedSessionIds(prev.sessions, s.sessions)
    if (ids.length === 0) return
    queueMicrotask(() => {
      const st = useChatStore.getState()
      if (st.hostId !== s.hostId) return
      for (const id of ids) st.noteSessionCompleted(id)
    })
  })

  // ── task_complete fallback: 通过 entries 状态变更收口的后台任务 ───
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
      if (!done) continue
      const taskKey = `task:${hostKeyOf(s.hostId)}\0${s.sessionId ?? ''}\0${entry.taskId || id}`
      if (seenRecent(taskKey, 10 * 60_000)) continue
      if (!shouldBrowserNotify('taskComplete', { viewingThisSession: true })) continue
      const failed = entry.status === 'failed'
      const detail = entry.title || entry.command || `Task ${id.slice(0, 8)}`
      const { title: sessionTitle, cwd } = sessionMetaFor(s.sessionId)
      const ctx = contextLabelFor(s.hostId, cwd)
      queueMicrotask(() => {
        systemNotify(
          `${ctx} ${failed ? '后台任务失败' : '后台任务完成'}`,
          formatNotifyBody(detail, '会话：', sessionTitle),
          { tag: `task:${entry.taskId || id}` },
        )
      })
    }
    runningTasks = now
  })
}

export function resetNotificationsDedupForTest(): void {
  dedupUntil.clear()
  runningTasks = new Set()
  syncedHubKey = ''
}

// ── document.title（统一状态标题）────────────────────────────────────
// 固定格式：`[状态] Agents Harness`，状态只取优先级最高的一个：
//   待处理（会话 awaiting：审批/提问挂起）> 思考中（会话 active +
//   后台任务运行中 + 本端 busy 兜底）> 已完成（别的会话跑完待查看，
//   即侧边栏 ✓ 对勾）> 空闲（全零）。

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
    if (st.conn === 'busy' && !selfCounted) thinking++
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
