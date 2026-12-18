import { currentFeature, extensionScope, feature, missingFeatureSession } from '../extensions'
import { sendControlPrompt } from '../control'
import { commandAccess } from '../commandAccess'
import type { McpListServer } from '../../../api/transport'
import type { RuntimeFeatures } from '../runtimeFeatures'
import type { ScrollEntry } from '../../../api/types'
import type { ChatState, SetState, McpServerInfo } from '../types'
import { nid } from '../ids'
import { appendEntry } from '../entries'
import { scheduledTaskDeletedText } from '../tasks'
import { formatTurnDuration } from '../format'
import { blockGuestWrite } from '../guestMode'

/** Composer status while /flush runs (TUI AgentCommand::MemoryFlush label). */
const FLUSH_STATUS = 'Flushing memory…'
/** Composer status while a /remember note is being rewritten (no TUI label). */
const REWRITE_STATUS = '正在改写记忆笔记…'

export function extensionActions(set: SetState, get: () => ChatState) {
  let mcpRead: { key: string; pending: Promise<McpListServer[]> } | undefined
  const mcpKey = () => JSON.stringify([extensionScope(get()), get().mcpVersion])
  const mcpTarget = () => {
    const { sessionId, cwd } = get()
    return sessionId ? { sessionId, cwd } : undefined
  }
  const manageMcp = async (write: (mcp: NonNullable<RuntimeFeatures['manageMcp']>) => Promise<unknown>) => {
    const mcp = feature(get(), 'manageMcp')
    if (!mcp) throw new Error('当前设备未授权 MCP 管理')
    if (mcp.idle && get().conn === 'busy') throw new Error('请等待当前回合结束')
    const key = mcpKey()
    await write(mcp)
    if (key !== mcpKey()) return
    set({ mcpVersion: get().mcpVersion + 1 })
    void get().syncMcpServers()
  }
  const mcpList = async () => {
    const mcp = feature(get(), 'mcp')
    if (!mcp) throw new Error('当前设备不支持 MCP 管理')
    const key = mcpKey()
    if (mcpRead?.key === key) return mcpRead.pending
    const pending = mcp.list(get().sessionId, get().cwd).then(servers => {
      if (mcpKey() !== key) throw new Error('会话已切换')
      return servers
    }).finally(() => { if (mcpRead?.pending === pending) mcpRead = undefined })
    mcpRead = { key, pending }
    return pending
  }

  return {
  requestRecap: async () => {
    const state = get()
    const current = currentFeature(get, 'recap')
    const recap = current()
    if (!recap || !state.sessionId) return
    try {
      await recap.request(state.sessionId)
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
    const sid = get().sessionId
    if (!sid) {
      if (!missingFeatureSession(get(), 'btw')) return
      appendEntry(set, { kind: 'error', text: 'btw 失败: 无活动会话' })
      return
    }
    const current = currentFeature(get, 'btw')
    const btw = current()
    if (!btw) return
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
      const answer = await btw.ask(sid, question)
      if (!current()) return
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
    if (!st.sessionId) {
      if (!missingFeatureSession(st, 'manageMemory')) return
      appendEntry(set, { kind: 'error', text: '记忆刷新失败: 无活动会话' })
      return
    }
    const current = currentFeature(get, 'manageMemory')
    const memory = current()
    if (!memory || !commandAccess(st).idle) return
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
      const { summary, succeeded } = await memory.flush(sid)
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
    if (!st.sessionId) {
      if (!missingFeatureSession(st, 'manageMemory')) return
      appendEntry(set, { kind: 'error', text: '记忆笔记失败: 无活动会话' })
      return
    }
    const current = currentFeature(get, 'manageMemory')
    const memory = current()
    if (!memory || !commandAccess(st).idle) return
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
      const text = await memory.rewrite(sid, rawText, extractRememberContext(st))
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

  workflowControl: (runId, action) => {
    const st = get()
    const workflows = feature(st, 'manageWorkflows')
    if (!workflows || !commandAccess(st).prompt) return
    const run = st.workflowRuns[runId]
    if (!run) return
    const targetStatus =
      action === 'pause' ? 'paused' : action === 'resume' ? 'running' : 'cancelled'
    set({
      workflowRuns: {
        ...st.workflowRuns,
        [runId]: { ...run, status: targetStatus, pendingControl: action },
      },
    })
    const { prompt, status } = workflows.control(run.name, action)
    sendControlPrompt(get, set, prompt, status)
  },

  /**
   * "Save script" — local-only: copies the run's script payload (when
   * the workflow_updated event carried one) to the clipboard and reports
   * a summary on the status line. No wire round-trip; runs without a
   * script payload just report it as unavailable.
   */
  saveWorkflowScript: async (runId) => {
    const current = currentFeature(get, 'workflows')
    if (!current()) return
    const run = get().workflowRuns[runId]
    if (!run) return
    const script = run.script ?? ''
    if (!script.trim()) {
      set({
        statusText: `工作流「${run.name}」脚本不可用（workflow_updated 未携带 script 字段）`,
      })
      return
    }
    try {
      await navigator.clipboard.writeText(script)
      if (!current()) return
      set({
        statusText: `已复制「${run.name}」脚本到剪贴板（${script.length} 字符）`,
      })
    } catch (e) {
      if (!current()) return
      set({
        statusText: `复制失败: ${e instanceof Error ? e.message : String(e)}`,
      })
    }
  },

  deleteScheduledTask: async (taskId) => {
    const current = currentFeature(get, 'scheduler')
    const scheduler = current()
    const { sessionId } = get()
    if (!scheduler || !sessionId) return
    try {
      await scheduler.remove(sessionId, taskId)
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
    if (blockGuestWrite(get()) || !feature(get(), 'mcp')) return
    const key = mcpKey()
    try {
      const servers = prefetched ?? await mcpList()
      if (key !== mcpKey()) return
      if (feature(get(), 'mcp')?.session) {
        set({ mcpServers: servers })
        return
      }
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
      if (key === mcpKey()) console.warn('[syncMcpServers] failed to sync mcp servers:', e)
    }
  },

  mcpList,

  mcpToggle: (name, enabled) => manageMcp(mcp => mcp.toggle(name, enabled, mcpTarget())),
  mcpToggleTool: (server, tool, enabled) => manageMcp(mcp => {
    if (!mcp.toggleTool) throw new Error('当前运行时不支持单独开关 MCP 工具')
    return mcp.toggleTool(server, tool, enabled, mcpTarget())
  }),
  mcpAdd: server => manageMcp(mcp => mcp.add(server, mcpTarget())),
  mcpRemove: name => manageMcp(mcp => mcp.remove(name, mcpTarget())),

  mcpAuthTrigger: async (name) => {
    const current = currentFeature(get, 'mcpAuth')
    const auth = current()
    if (!auth) throw new Error('当前设备未授权 MCP 登录')
    const result = await auth.login(name, mcpTarget())
    if (!current()) throw new Error('会话已切换')
    return result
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
