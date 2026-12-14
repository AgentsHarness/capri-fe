import { currentExtension, extension, extensionScope, sessionExtension } from '../extensions'
import { activityAccess, activityScope } from '../activity'
import { commandAccess } from '../commandAccess'
import { transport, type McpListServer } from '../../../api/client'
import type { TaskKillSource } from '../../../api/rpc/tasks'
import type { ScrollEntry } from '../../../api/types'
import type { ChatState, SetState, McpServerInfo } from '../types'
import { nid } from '../ids'
import { appendEntry } from '../entries'
import {
  scheduledTaskDeletedText,
  settleUntrackedTask,
  TASK_KILL_STATUS_TEXT,
} from '../tasks'
import { formatTurnDuration } from '../format'
import { memoryFlushOutcome } from '../../../lib/memory'
import { usePins } from '../../historyPins'
import { captureAsyncScope, isAsyncScopeCurrent } from '../globals'
import { branchActions } from './branches'
import { clearPlanMode } from '../modePersist'
import { pushToast } from '../../toast'
import { blockGuestWrite } from '../guestMode'

/** Composer status while /flush runs (TUI AgentCommand::MemoryFlush label). */
const FLUSH_STATUS = 'Flushing memory…'
/** Composer status while a /remember note is being rewritten (no TUI label). */
const REWRITE_STATUS = '正在改写记忆笔记…'

export function xaiActions(set: SetState, get: () => ChatState) {
  let mcpRead: { key: string; pending: Promise<McpListServer[]> } | undefined
  const mcpKey = () => JSON.stringify([extensionScope(get()), get().mcpVersion])
  const mcpChanged = (key: string) => {
    if (key !== mcpKey()) return
    set({ mcpVersion: get().mcpVersion + 1 })
    void get().syncMcpServers()
  }
  const mcpList = async () => {
    if (!extension(get(), 'grok.mcp')) throw new Error('当前设备不支持 MCP 管理')
    const key = mcpKey()
    if (mcpRead?.key === key) return mcpRead.pending
    const pending = transport.mcpList().then(result => {
      if (mcpKey() !== key) throw new Error('会话已切换')
      return result.servers ?? []
    }).finally(() => { if (mcpRead?.pending === pending) mcpRead = undefined })
    mcpRead = { key, pending }
    return pending
  }

  return {
  ...branchActions(set, get),
  requestRecap: async () => {
    if (!sessionExtension(get(), 'grok.recap')) return
    const current = currentExtension(get, 'grok.recap')
    try {
      await transport.recap(false, get().sessionId)
      if (!current()) return
      // fire-and-forget：显示等待指示（turn status 行 spinner + 相位
      // 计时），直到 session_recap / session_recap_unavailable 返回。
      // 绑定发起会话：只有该会话活动时显示，切换会话不残留。
      set({ recapPendingFor: get().sessionId, statusText: '正在生成摘要…' })
    } catch (e) {
      if (!current()) return
      const msg = e instanceof Error ? e.message : String(e)
      set({
        recapPendingFor: undefined,
        statusText: '摘要失败',
        entries: [...get().entries, { id: nid(), kind: 'error', text: msg }],
      })
    }
  },

  /**
   * /btw — 旁路小话（x.ai/btw）：不打断当前回合，直接发请求、不占 prompt
   * 队列。等待反馈是滚动区里一条进行中的 btw 条目（金色脉冲），HTTP 响应
   * 到达后按 id 原位更新为答案（markdown）或错误。
   * 按会话绑定：条目属于发起会话的 entries——用户切走会话后更新按 id
   * 找不到条目即自然失效，不会把答案/错误写进别的会话的滚动区（与
   * recapPendingFor 同款防跨会话残留）。
   */
  askBtw: async (question) => {
    if (!extension(get(), 'grok.btw')) return
    const current = currentExtension(get, 'grok.btw')
    const sid = get().sessionId
    if (!sid) {
      appendEntry(set, { kind: 'error', text: 'btw 失败: 无活动会话' })
      return
    }
    const id = nid()
    set({
      entries: [
        ...get().entries,
        // 默认展开：TUI 的 /btw 回答先落在提问框上方的 inline panel，
        // 收起时才以折叠块进滚动区；FE 没有那块 inline panel，答案只有
        // 这一条区块——折叠就等于「问完了没显示回答」。←/→ 仍可折叠。
        { id, kind: 'btw', question, streaming: true, open: true },
      ],
    })
    try {
      const raw = await transport.btw({ question, sessionId: sid })
      if (!current()) return
      const answer =
        raw && typeof raw === 'object'
          ? String((raw as Record<string, unknown>).answer ?? '')
          : ''
      set((s) => ({ entries: patchBtw(s.entries, id, { answer, streaming: false }) }))
    } catch (e) {
      if (!current()) return
      const msg = e instanceof Error ? e.message : String(e)
      // 错误态留在区块里直接可见（open 展开），不静默。
      set((s) => ({
        entries: patchBtw(s.entries, id, {
          error: msg,
          streaming: false,
          open: true,
        }),
      }))
    }
  },

  /**
   * Memory system — /flush (TUI /flush): persist the session's knowledge
   * to memory right now. The start marker goes up before the request and the
   * outcome line is built from the reply (the agent's MemoryFlushResponse),
   * the same way the pager renders its command RPC. The wire's
   * memory_flush_* notifications also cover background flushes and therefore
   * render nothing (docs 13-memory.md "Memory Notifications").
   */
  memoryFlush: async () => {
    const st = get()
    const current = currentExtension(get, 'grok.memory', true)
    if (!current() || (st.sessionId && !commandAccess(st).idle)) return
    if (!st.sessionId) {
      appendEntry(set, { kind: 'error', text: '记忆刷新失败: 无活动会话' })
      return
    }
    const prevStatus = st.statusText ?? ''
    const sid = st.sessionId
    appendEntry(set, { kind: 'session_event', text: '正在刷新记忆…' })
    set({
      statusText: FLUSH_STATUS,
      memoryCommandPending: { sessionId: sid, label: FLUSH_STATUS, startedAt: Date.now() },
    })
    const pending = get().memoryCommandPending
    const startedAt = Date.now()
    try {
      const { summary, succeeded } = memoryFlushOutcome(await transport.memoryFlush(sid))
      // 会话在命令期间被切走：结果行属于发起它的那个视图，放弃追加。
      if (current()) {
        appendEntry(set, {
          kind: 'session_event',
          text: `${summary}（${formatTurnDuration(Date.now() - startedAt)}）· /memory 查看`,
          warning: !succeeded,
        })
      }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (current()) {
        appendEntry(set, { kind: 'error', text: `记忆刷新失败: ${msg}` })
      }
    }
    // Restore the idle status text unless something else took the slot while
    // the command ran (a prompt sent meanwhile must keep its own status).
    if (get().memoryCommandPending !== pending) return
    set((s) => ({
      ...(current() && s.statusText === FLUSH_STATUS ? { statusText: prevStatus } : {}),
      ...(s.memoryCommandPending?.sessionId === sid ? { memoryCommandPending: undefined } : {}),
    }))
  },

  /**
   * Memory system — /remember <note>: the raw note goes through
   * POST /api/memory-rewrite → _x.ai/memory/rewrite, a one-shot LLM
   * reformat for MEMORY.md. That call does NOT persist — the TUI writes
   * the chosen text into its LOCAL memory storage, and the web FE has no
   * such channel (no save endpoint), so the rewritten entry is presented
   * in the scrollback instead of behind a fake confirm dialog. sessionId
   * is passed explicitly — never rely on the host's active-session
   * fallback.
   */
  rememberNote: async (rawText: string) => {
    const st = get()
    const current = currentExtension(get, 'grok.memory', true)
    if (!current() || (st.sessionId && !commandAccess(st).idle)) return
    if (!st.sessionId) {
      appendEntry(set, { kind: 'error', text: '记忆笔记失败: 无活动会话' })
      return
    }
    const sid = st.sessionId
    // 改写是模型调用、传输层没有截止（TUI 侧同样无截止），所以占住状态行
    // 让等待可见。TUI 没有对应的命令 label：它的 /remember 先开审阅弹窗
    // 显示原文，改写稿异步填入（rewrite_nonce）；web 没有那个弹窗，就用
    // 状态行替代。
    set({
      memoryCommandPending: { sessionId: sid, label: REWRITE_STATUS, startedAt: Date.now() },
    })
    const pending = get().memoryCommandPending
    try {
      const data: unknown = await transport.memoryRewrite(
        sid,
        rawText,
        extractRememberContext(st),
      )
      const rewritten =
        data && typeof data === 'object'
          ? (data as { result?: { rewritten?: unknown } }).result?.rewritten
          : undefined
      const text =
        typeof rewritten === 'string' && rewritten.trim() ? rewritten : rawText
      if (!current()) return
      appendEntry(
        set,
        text === rawText
          ? { kind: 'session_event', text: `记忆笔记（原文）:\n${rawText}` }
          : {
              kind: 'session_event',
              text: `记忆笔记（改写稿）:\n${text}\n\n── 原文 ──\n${rawText}`,
            },
      )
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      if (current()) {
        appendEntry(set, { kind: 'error', text: `记忆笔记失败: ${msg}` })
      }
    } finally {
      set((s) =>
        s.memoryCommandPending === pending
          ? { memoryCommandPending: undefined }
          : {},
      )
    }
  },

  renameSession: async (title) => {
    const scope = captureAsyncScope(get, get().sessionId)
    try {
      await transport.renameSession(title, scope.sessionId)
      if (!isAsyncScopeCurrent(get, scope)) return
      set({ sessionTitle: title, statusText: `已重命名为「${title}」` })
      void get().refreshSessionLists()
    } catch (e) {
      if (!isAsyncScopeCurrent(get, scope)) return
      const msg = e instanceof Error ? e.message : String(e)
      set({
        entries: [...get().entries, { id: nid(), kind: 'error', text: `重命名失败: ${msg}` }],
      })
    }
  },

  cancelSubagent: async (subagentId) => {
    if (!activityAccess(get()).cancel) return
    const scope = activityScope(get())
    try {
      await transport.cancelSubagent(subagentId, get().sessionId)
      if (scope !== activityScope(get())) return
      set({ phaseText: '正在取消子代理…' })
    } catch (e) {
      if (scope !== activityScope(get())) return
      if (get().cwd) void get().refreshRunningTasks(get().sessionId!, get().cwd!)
      const msg = e instanceof Error ? e.message : String(e)
      set({
        entries: [...get().entries, { id: nid(), kind: 'error', text: `取消子代理失败: ${msg}` }],
      })
    }
  },

  killTask: async (taskId, opts) => {
    if (!activityAccess(get()).kill) return
    const scope = activityScope(get())
    // notifyAgent 决定 wire 上的 source：false → teardown（agent 收尾时不再
    // 为这条任务唤醒模型）；其余一律 clientUi，与 agent 自己的缺省一致。
    const source: TaskKillSource = opts?.notifyAgent === false ? 'teardown' : 'clientUi'
    try {
      // 结果必须读 outcome：agent 把 not_found 包在成功响应里返回，
      // 只看 HTTP ok 会把"这个进程里没有这条任务"演成"正在终止"。
      const outcome = await transport.killTask(taskId, get().sessionId, source)
      if (scope !== activityScope(get())) return
      if (outcome === 'killed') {
        // task_completed 紧随其后，由它把行结算掉；phaseText 只在回合
        // 运行时可见，所以这里同时给一条 toast。
        if (!get().activityFinished?.has(taskId)) set({ phaseText: TASK_KILL_STATUS_TEXT })
        pushToast(
          source === 'teardown'
            ? '已请求静默终止后台任务（不通知 agent）'
            : '已请求终止后台任务',
          { type: 'success' },
        )
        return
      }
      if (outcome === 'already_exited') {
        // No task_completed will ever arrive for a task that exited while
        // this UI wasn't tracking it — settle the row here.
        settleUntrackedTask(get, set, taskId)
        pushToast('该任务已退出', { type: 'info' })
        return
      }
      if (outcome === 'not_found') {
        // 本 agent 进程的注册表里没有这条任务（上一代进程残留，或由别的
        // 客户端持有）：这里杀不掉它，行就地摘除，别再挂个假的"运行中"。
        settleUntrackedTask(get, set, taskId)
        pushToast('该任务不属于当前进程，无法在此终止', { type: 'warning' })
        return
      }
      if (get().cwd) void get().refreshRunningTasks(get().sessionId!, get().cwd!)
      pushToast('已发送终止请求（未收到结果确认）', { type: 'info' })
    } catch (e) {
      if (scope !== activityScope(get())) return
      if (get().cwd) void get().refreshRunningTasks(get().sessionId!, get().cwd!)
      const msg = e instanceof Error ? e.message : String(e)
      set({
        entries: [...get().entries, { id: nid(), kind: 'error', text: `终止任务失败: ${msg}` }],
      })
    }
  },

  deleteSession: async (sessionId, cwd) => {
    // Capture the verdict BEFORE the delete request: sessionDelete can
    // take a while (worktree cleanup etc.), and the user may switch to
    // that session mid-request — the auto-fallback decision must reflect
    // the session's identity when the delete was issued, not after the
    // await (otherwise a historical delete could spuriously end the
    // newly-focused session and create a fresh one).
    const isCurrent = sessionId === get().sessionId
    try {
      await transport.sessionDelete(sessionId, cwd)
      usePins.getState().removeSessionPrefs(sessionId)
      get().clearCompletedNotice?.(sessionId)
      clearPlanMode(sessionId)
      set({ statusText: `已删除会话 ${sessionId.slice(0, 8)}` })
      // Deleting the ACTIVE session lands in the EMPTY state (no
      // auto-new): reset all session-scoped state and drop the anchor.
      // The host clears its active-session pointer on the same delete,
      // so the next prompt without a sessionId creates a fresh session
      // there. Historical deletes just refresh the list.
      // resetToEmpty bumps sessionSwitchGen — run it BEFORE the list
      // refreshes: both capture an async scope keyed on that generation,
      // and a bump after dispatch makes isAsyncScopeCurrent drop the
      // fresh lists (the sidebar kept showing the deleted session until
      // an unrelated refresh).
      if (isCurrent) get().resetToEmpty()
      void get().refreshSessionLists()
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      set({
        entries: [...get().entries, { id: nid(), kind: 'error', text: `删除会话失败: ${msg}` }],
      })
    }
  },

  deleteScheduledTask: async (taskId) => {
    if (!sessionExtension(get(), 'grok.scheduler')) return
    const current = currentExtension(get, 'grok.scheduler')
    const s = get()
    if (!s.sessionId) {
      set({ statusText: '删除调度任务失败: 无活动会话' })
      return
    }
    try {
      await transport.schedulerDelete(s.sessionId, taskId)
      if (!current()) return
      // Optimistic local removal — the host's scheduled_task_deleted SSE
      // (either carrier) arrives later and is idempotent on a missing id.
      // 用户主动删除 → reason=deleted 的提示文案（reason 回退链的
      // 迟到 SSE 会再补一条 session_event 行）。
      set({
        statusText: scheduledTaskDeletedText('deleted'),
        scheduledTasks: get().scheduledTasks.filter((t) => t.taskId !== taskId),
      })
    } catch (e) {
      if (!current()) return
      const msg = e instanceof Error ? e.message : String(e)
      set({
        entries: [...get().entries, { id: nid(), kind: 'error', text: `删除调度任务失败: ${msg}` }],
      })
    }
  },

  // ── MCP management (TUI /mcps — host endpoints may be unsupported;
  //    every method rethrows so the McpPanel renders the failure inline) ──
  syncMcpServers: async (prefetched?: McpListServer[]) => {
    // 访客不挂 MCP 面板，也不该为只读视图拉 host 的 MCP 配置。
    if (blockGuestWrite(get()) || !extension(get(), 'grok.mcp')) return
    if (!prefetched && typeof transport.mcpList !== 'function') return
    try {
      const key = mcpKey()
      const servers = prefetched ?? await mcpList()
      if (key !== mcpKey()) return
      const existingMap = new Map(get().mcpServers.map((s) => [s.name, s]))
      const rows: McpServerInfo[] = servers.map((s) => {
        const existing = existingMap.get(s.name)
        return {
          name: s.name,
          displayName: s.displayName ?? existing?.displayName,
          source: s.source ?? existing?.source,
          sourceLabel: s.sourceLabel ?? existing?.sourceLabel,
          status: s.status ?? existing?.status,
          reason: existing?.reason,
          detail: existing?.detail,
          command: s.command ?? existing?.command,
          args: s.args ?? existing?.args,
          env: s.env ?? existing?.env,
          url: s.url ?? existing?.url,
          type: s.type ?? existing?.type,
          headers: s.headers ?? existing?.headers,
          enabled: s.enabled ?? existing?.enabled,
          authRequired: s.authRequired ?? existing?.authRequired,
          setupRequired: s.setupRequired ?? existing?.setupRequired,
          toolCount: s.toolCount ?? s.tools?.length ?? existing?.toolCount,
          tools: s.tools ?? existing?.tools,
        }
      })
      set({ mcpServers: rows })
    } catch (e) {
      console.warn('[syncMcpServers] failed to sync mcp servers:', e)
    }
  },

  mcpList,

  mcpToggle: async (name, enabled) => {
    const key = mcpKey()
    if (!extension(get(), 'grok.mcp', true)) throw new Error('当前设备未授权 MCP 管理')
    await transport.mcpToggle(name, enabled)
    mcpChanged(key)
  },

  mcpToggleTool: async (serverName, toolName, enabled) => {
    const key = mcpKey()
    if (!extension(get(), 'grok.mcp', true)) throw new Error('当前设备未授权 MCP 管理')
    await transport.mcpToggleTool(serverName, toolName, enabled, undefined, get().sessionId)
    mcpChanged(key)
  },

  mcpAdd: async (server) => {
    const key = mcpKey()
    if (!extension(get(), 'grok.mcp', true)) throw new Error('当前设备未授权 MCP 管理')
    await transport.mcpAdd(server)
    mcpChanged(key)
  },

  mcpRemove: async (name) => {
    const key = mcpKey()
    if (!extension(get(), 'grok.mcp', true)) throw new Error('当前设备未授权 MCP 管理')
    await transport.mcpRemove(name)
    mcpChanged(key)
  },

  mcpAuthTrigger: async (name) => {
    if (!extension(get(), 'grok.mcp.auth')) throw new Error('当前设备未授权 MCP 登录')
    const r = await transport.mcpAuthTrigger(name)
    // Agent contract: { status, setup?, error? } — surface a readable
    // message; keep url/code passthrough for hosts that offer an OAuth
    // link directly.
    const status = typeof r.status === 'string' ? r.status : undefined
    const error = typeof r.error === 'string' && r.error ? r.error : undefined
    const message =
      status === 'failed'
        ? `认证失败${error ? `: ${error}` : ''}`
        : status === 'setup_required'
          ? '该服务器需要先完成配置（setup）'
          : status === 'authenticated'
            ? '认证成功'
            : error
              ? `认证异常: ${error}`
              : undefined
    return {
      ...(typeof r.url === 'string' && r.url ? { url: r.url } : {}),
      ...(typeof r.code === 'string' && r.code ? { code: r.code } : {}),
      ...(message ? { message } : {}),
    }
  },
  } satisfies Partial<ChatState>
}

/**
 * 按 id 原位更新 btw 条目（答案/错误落位）；id 不在当前 entries（用户已
 * 切走会话）→ 原样返回原数组（引用不变，zustand 浅比较跳过重渲染）。
 */
function patchBtw(
  entries: ScrollEntry[],
  id: string,
  patch: { answer?: string; error?: string; streaming: boolean; open?: boolean },
): ScrollEntry[] {
  let changed = false
  const out = entries.map((e) => {
    if (e.id === id && e.kind === 'btw') {
      changed = true
      return { ...e, ...patch }
    }
    return e
  })
  return changed ? out : entries
}

/**
 * 轻量版会话上下文（TUI `extract_session_context` 的浏览器替代）：
 * CWD + 最近 5 条 user 文本（各截断 200 字符），供 memory/rewrite 的
 * 改写调用携带。纯读滚动区，无 DOM/fs 依赖。
 */
function extractRememberContext(st: ChatState): string {
  const parts = [`CWD: ${st.cwd ?? ''}`]
  const recent: string[] = []
  for (let i = st.entries.length - 1; i >= 0 && recent.length < 5; i--) {
    const e = st.entries[i]
    if (e && e.kind === 'user' && typeof e.text === 'string') {
      const t = e.text.trim()
      if (t) recent.push(t.length > 200 ? `${t.slice(0, 200)}...` : t)
    }
  }
  if (recent.length) {
    recent.reverse()
    parts.push('Recent prompts:', ...recent.map((p) => `- ${p}`))
  }
  return parts.join('\n')
}
