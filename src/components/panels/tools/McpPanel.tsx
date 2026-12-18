import { useCodexTheme } from '../../../store/theme'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Play, Plus, RefreshCw, Search, Sliders, Terminal, Wrench, X } from 'lucide-react'
import { useChatStore } from '../../../store/chat'
import { detectBinary } from '../../../api/runtimeBinaries'
import { currentRuntime, hostRuntimes } from '../../../store/chat/runtimes'
import { currentFeature, extensionScope, feature } from '../../../store/chat/extensions'
import { commandAccess } from '../../../store/chat/commandAccess'
import { hasPendingInteraction } from '../../../store/chat/pending'
import { mcpTone } from '../../../store/chat/mcpStatus'
import { safeHttpUrl } from '../../../lib/mcpElicit'
import type { McpListServer } from '../../../api/transport'
import {
  actionLabel,
  mcpResult,
  type McpResult,
  parseArgsInput,
  parseEnvInput,
  parseHeadersInput,
  rowMatchesQuery,
  rowStatus,
  toolCountOf,
  type McpRow,
} from '../../../lib/mcpPanel'
import { native } from '../../../api/rpc/native'
import { useStreams } from '../../scrollback/useTaskRows'
import { McpServerCard } from './mcp/McpServerCard'
import { AddServerPanel, CallToolPanel, ReadResourcePanel } from './mcp/McpServerDialogs'

/**
 * MCP server panel — web counterpart of the TUI /mcps modal.
 *
 * Renders `rows` — the merged view of the event stream (mcp_server_status)
 * and the runtime’s configured servers. Single unified card list with real-time status,
 * server actions, configuration details, tool management, and debug console.
 */
export function McpPanel({
  open,
  onClose,
}: {
  open: boolean
  onClose: () => void
}) {
  const codex = useCodexTheme()
  const subscriptions = useStreams(native.subscriptions, native.unsubscribe, 'MCP 订阅')
  const manage = useChatStore(s => !!feature(s, 'manageMcp'))
  const offerDsh = useChatStore(s => {
    const runtime = currentRuntime(s)
    return (runtime?.id === 'grok' || runtime?.id === 'codex') && runtime.capabilities.clientResponse === true &&
      hostRuntimes(s)?.some(row => row.id === 'dsh' && row.available)
  })
  const sessionList = useChatStore(s => !!feature(s, 'mcp')?.session)
  const call = useChatStore(s => feature(s, 'mcpCall'))
  const idle = useChatStore(s => commandAccess(s).idle)
  const responding = useChatStore(hasPendingInteraction)
  const read = useChatStore(s => !!feature(s, 'mcpResource'))
  const mcpServers = useChatStore((s) => s.mcpServers)
  const mcpInit = useChatStore((s) => s.mcpInit)
  /** Bumped by mcp_tools_changed / mcp_servers_updated (no payload data). */
  const mcpVersion = useChatStore((s) => s.mcpVersion)
  const scope = useChatStore(extensionScope)
  const mcpList = useChatStore((s) => s.mcpList)
  const syncMcpServers = useChatStore((s) => s.syncMcpServers)
  const mcpToggle = useChatStore((s) => s.mcpToggle)
  const mcpToggleTool = useChatStore((s) => s.mcpToggleTool)
  const mcpAdd = useChatStore((s) => s.mcpAdd)
  const mcpRemove = useChatStore((s) => s.mcpRemove)
  const mcpAuthTrigger = useChatStore((s) => s.mcpAuthTrigger)
  const panelRef = useRef<HTMLDivElement>(null)

  // ── 管理 section state ──────────────────────────────────────────────
  const [list, setList] = useState<McpListServer[]>([])
  const [listLoading, setListLoading] = useState(false)
  const [listError, setListError] = useState<string>()
  const [busy, setBusy] = useState<{ name: string; action: 'toggle' | 'remove' | 'auth' } | null>(null)
  /** In-flight per-tool toggle ({server, tool}); exclusive with `busy`. */
  const [toolBusy, setToolBusy] = useState<{ server: string; tool: string } | null>(null)
  const [actionError, setActionError] = useState<string>()
  const [authResult, setAuthResult] = useState<{ name: string; url?: string; code?: string; message?: string } | null>(null)
  const [copiedCode, setCopiedCode] = useState(false)

  // ── 交互/折叠状态 ──
  const [searchQuery, setSearchQuery] = useState('')
  /** 只记用户显式点过的行；未记录的服务器默认收起（搜索命中工具名时例外）。 */
  const [collapsedTools, setCollapsedTools] = useState<Record<string, boolean>>({})

  // ── 添加服务器表单 ──
  const [addOpen, setAddOpen] = useState(false)
  /** stdio: command/args/env；http: url/type/headers（agent `McpServerTransportConfig::StreamableHttp`）。 */
  const [addTransport, setAddTransport] = useState<'stdio' | 'http'>('stdio')
  const [form, setForm] = useState({ name: '', command: '', args: '', env: '', url: '', type: 'http', headers: '' })
  const [formError, setFormError] = useState<string>()
  const [adding, setAdding] = useState(false)
  const [detectingDsh, setDetectingDsh] = useState(false)

  // ── 调用工具 / 读取资源（x.ai/mcp/call · x.ai/mcp/read_resource）──
  const [callOpen, setCallOpen] = useState(false)
  const [callForm, setCallForm] = useState({ server: '', tool: '', args: '' })
  const [callResult, setCallResult] = useState<McpResult>()
  const [callError, setCallError] = useState<string>()
  const [calling, setCalling] = useState(false)

  const [readOpen, setReadOpen] = useState(false)
  const [readForm, setReadForm] = useState({ server: '', uri: '' })
  const [readResult, setReadResult] = useState<McpResult>()
  const [readError, setReadError] = useState<string>()
  const [reading, setReading] = useState(false)
  const reqSeq = useRef(0)
  // Session-scoped MCP reads hold the same Host operation lock as edits,
  // including while a cold session is being opened for its first list.
  const sessionPending = sessionList && (!idle || listLoading || reading || calling || adding)
  const editPending = sessionPending || busy != null || toolBusy != null

  /** Keep the previous list on failure and show the error inline. */
  const refreshList = useCallback(async () => {
    if (extensionScope(useChatStore.getState()) !== scope) return
    const seq = ++reqSeq.current
    setListLoading(true)
    setListError(undefined)
    try {
      const servers = await mcpList()
      if (seq === reqSeq.current && extensionScope(useChatStore.getState()) === scope) {
        setList(servers)
        void syncMcpServers(servers)
      }
    } catch (e) {
      if (seq === reqSeq.current) {
        setListError(e instanceof Error ? e.message : String(e))
      }
    } finally {
      if (seq === reqSeq.current) setListLoading(false)
    }
  }, [mcpList, syncMcpServers, scope])

  useEffect(() => {
    if (!open) return
    setList([])
    void refreshList()
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (hasPendingInteraction(useChatStore.getState()) || document.querySelector('dialog.gn-confirm[open]')) return
        e.preventDefault()
        e.stopPropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', onKey, true)
    panelRef.current?.focus()
    const invalidate = () => {
      reqSeq.current++
    }
    return () => {
      invalidate()
      window.removeEventListener('keydown', onKey, true)
    }
  }, [open, scope, onClose, refreshList])

  const seenMcpVersion = useRef(mcpVersion)
  useEffect(() => {
    if (seenMcpVersion.current === mcpVersion) return
    seenMcpVersion.current = mcpVersion
    if (open) void refreshList()
  }, [open, mcpVersion, refreshList])

  /**
   * Merge rule: event-stream rows (mcp_server_status) win for status;
   * the agent-list result supplements config/source and adds rows the
   * stream has not reported yet. Single unified row list.
   */
  const rows = useMemo(() => {
    const map = new Map<string, McpRow>()
    if (!sessionList) {
      for (const event of mcpServers) map.set(event.name, { ...event, fromList: false })
    }
    for (const item of list) {
      const event = map.get(item.name)
      map.set(item.name, {
        ...event, ...item, fromList: true,
        status: event?.status ?? item.status,
        source: event?.source ?? item.source,
        command: event?.command ?? item.command,
        args: event?.args ?? item.args,
        env: event?.env ?? item.env,
        url: event?.url ?? item.url,
        tools: item.tools ?? event?.tools,
      })
    }
    return [...map.values()]
  }, [mcpServers, list, sessionList])

  // 统计数值
  const stats = useMemo(() => {
    let connected = 0
    let totalTools = 0
    for (const r of rows) {
      const st = rowStatus(r)
      if (mcpTone(st) === 'ok') connected++
      totalTools += toolCountOf(r) ?? 0
    }
    return { connected, totalTools }
  }, [rows])

  // 搜索过滤（小写关键词，空串 = 不过滤）
  const query = searchQuery.trim().toLowerCase()
  const filteredRows = useMemo(() => {
    if (!query) return rows
    return rows.filter((r) => rowMatchesQuery(r, query))
  }, [rows, query])

  const runAction = async (
    name: string,
    action: 'toggle' | 'remove' | 'auth',
    fn: () => Promise<unknown>,
  ) => {
    if (busy || toolBusy) return
    setBusy({ name, action })
    setActionError(undefined)
    setAuthResult(null)
    try {
      await fn()
    } catch (e) {
      if (action !== 'auth') void refreshList()
      setActionError(`${actionLabel(action)}「${name}」失败: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setBusy(null)
    }
  }

  const toggleServer = (name: string, enabled: boolean) =>
    void runAction(name, 'toggle', async () => {
      await mcpToggle(name, enabled)
      setList((prev) => prev.map((s) => (s.name === name ? { ...s, enabled } : s)))
      if (extensionScope(useChatStore.getState()) !== scope) return
      useChatStore.setState({ statusText: `已${enabled ? '启用' : '禁用'} MCP 服务器 ${name}` })
    })

  const toggleTool = async (server: string, tool: string, enabled: boolean) => {
    if (busy || toolBusy) return
    setToolBusy({ server, tool })
    setActionError(undefined)
    try {
      await mcpToggleTool(server, tool, enabled)
      setList((prev) =>
        prev.map((s) =>
          s.name === server
            ? {
                ...s,
                tools: s.tools?.map((t) => (t.name === tool ? { ...t, enabled } : t)),
              }
            : s,
        ),
      )
      if (extensionScope(useChatStore.getState()) !== scope) return
      useChatStore.setState({ statusText: `已${enabled ? '启用' : '禁用'}工具 ${tool}（${server}）` })
      void refreshList()
    } catch (e) {
      void refreshList()
      setActionError(`工具启停「${tool}」失败: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setToolBusy(null)
    }
  }

  const removeServer = (name: string) => {
    if (busy || toolBusy) return
    void runAction(name, 'remove', async () => {
      await mcpRemove(name)
      setList((prev) => prev.filter((s) => s.name !== name))
      if (extensionScope(useChatStore.getState()) !== scope) return
      useChatStore.setState({ statusText: `已删除 MCP 服务器 ${name}` })
    })
  }

  const authServer = (name: string) =>
    void runAction(name, 'auth', async () => {
      const r = await mcpAuthTrigger(name)
      const url = typeof r.url === 'string' && safeHttpUrl(r.url) ? r.url : undefined
      setAuthResult({ name, ...r, url })
    })

  /**
   * HTTP / stdio 两个分支共同的收尾：成功写状态、关闭弹窗、清空表单并刷新
   * 列表，失败写 formError，finally 结束 adding。
   */
  const finishAdd = async (payload: Parameters<typeof mcpAdd>[0]) => {
    setFormError(undefined)
    setAdding(true)
    try {
      await mcpAdd(payload)
      if (extensionScope(useChatStore.getState()) !== scope) return
      useChatStore.setState({ statusText: `已添加 MCP 服务器 ${payload.name}` })
      setAddOpen(false)
      setForm({ name: '', command: '', args: '', env: '', url: '', type: 'http', headers: '' })
      void refreshList()
    } catch (e) {
      void refreshList()
      setFormError(`添加失败: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setAdding(false)
    }
  }

  const fillDsh = async () => {
    const preset = { ...form, name: 'dsh_cua', args: '--profile cua-mcp', env: 'DSH_CUA_CONSENT=elicit' }
    setFormError(undefined)
    setForm(preset)
    setDetectingDsh(true)
    const command = await detectBinary('dsh', { configured: true }).catch(() => '')
    // Keep edits made while the Host was resolving its executable.
    setForm(current => current === preset ? { ...preset, command } : current)
    setDetectingDsh(false)
  }

  const submitAdd = async () => {
    const name = form.name.trim()
    if (!name) {
      setFormError('name 为必填项')
      return
    }
    if (addTransport === 'http') {
      const url = form.url.trim()
      if (!/^https?:\/\//i.test(url)) {
        setFormError('url 必填且需以 http:// 或 https:// 开头')
        return
      }
      const headers = parseHeadersInput(form.headers)
      if (typeof headers === 'string') {
        setFormError(headers)
        return
      }
      await finishAdd({
        name,
        url,
        ...(form.type.trim() && form.type.trim() !== 'http' ? { type: form.type.trim() } : {}),
        ...(headers && Object.keys(headers).length > 0 ? { headers } : {}),
      })
      return
    }
    const command = form.command.trim()
    if (!command) {
      setFormError('command 为必填项')
      return
    }
    const args = parseArgsInput(form.args)
    if (typeof args === 'string') {
      setFormError(args)
      return
    }
    const env = parseEnvInput(form.env)
    if (typeof env === 'string') {
      setFormError(env)
      return
    }
    await finishAdd({ name, command, args, env })
  }

  const submitCall = async () => {
    const server = callForm.server.trim()
    const tool = callForm.tool.trim()
    if (!server || !tool) {
      setCallError('server 和 tool 为必填项')
      return
    }
    let args: unknown
    const raw = callForm.args.trim()
    if (raw) {
      try {
        args = JSON.parse(raw) as unknown
      } catch {
        setCallError('arguments 不是合法 JSON')
        return
      }
    }
    const current = currentFeature(useChatStore.getState, 'mcpCall', scope)
    const mcp = current()
    const { sessionId } = useChatStore.getState()
    if (!mcp || !sessionId || calling || (mcp.idle && !commandAccess(useChatStore.getState()).idle)) return
    setCallError(undefined)
    setCallResult(undefined)
    setCalling(true)
    try {
      const url = rows.find((r) => r.name === server)?.url
      const result = await mcp.call({
        server,
        tool,
        sessionId,
        ...(url ? { serverUrl: url } : {}),
        ...(args !== undefined ? { args } : {}),
      })
      if (!current()) return
      setCallResult(mcpResult(result))
      useChatStore.setState({ statusText: `已调用 MCP 工具 ${server}__${tool}` })
    } catch (e) {
      if (current()) setCallError(`调用失败: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setCalling(false)
    }
  }

  const submitRead = async () => {
    const server = readForm.server.trim()
    const uri = readForm.uri.trim()
    if (!server || !uri) {
      setReadError('server 和 uri 为必填项')
      return
    }
    const current = currentFeature(useChatStore.getState, 'mcpResource', scope)
    const mcp = current()
    const { sessionId } = useChatStore.getState()
    if (!mcp || !sessionId) return
    setReadError(undefined)
    setReadResult(undefined)
    setReading(true)
    try {
      const result = await mcp.read({ server, uri, sessionId })
      if (!current()) return
      setReadResult(mcpResult(result))
      useChatStore.setState({ statusText: `已读取 MCP 资源 ${uri}` })
    } catch (e) {
      if (current()) setReadError(`读取失败: ${e instanceof Error ? e.message : String(e)}`)
    } finally {
      setReading(false)
    }
  }

  /** 快捷调用某个工具：打开调用工具表单并预填参数 */
  const quickCallTool = (server: string, tool: string) => {
    setCallForm({ server, tool, args: '' })
    setCallError(undefined)
    setCallResult(undefined)
    setAddOpen(false)
    setReadOpen(false)
    setCallOpen(true)
  }

  const quickReadResource = (server: string, uri: string) => {
    setReadForm({ server, uri })
    setReadError(undefined)
    setReadResult(undefined)
    setAddOpen(false)
    setCallOpen(false)
    setReadOpen(true)
  }

  const [copiedResult, setCopiedResult] = useState(false)

  const copyAuthCode = (code: string) => {
    void navigator.clipboard?.writeText(code)
    setCopiedCode(true)
    setTimeout(() => setCopiedCode(false), 2000)
  }
  const copyResult = (text: string) => {
    void navigator.clipboard?.writeText(text)
    setCopiedResult(true)
    setTimeout(() => setCopiedResult(false), 2000)
  }
  const closeAddPanel = () => {
    setAddOpen(false)
    setFormError(undefined)
  }
  const closeCallPanel = () => {
    setCallOpen(false)
    setCallError(undefined)
    setCallResult(undefined)
  }
  const closeReadPanel = () => {
    setReadOpen(false)
    setReadError(undefined)
    setReadResult(undefined)
  }

  if (!open) return null

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center gn-modal-dim p-4"
      style={responding ? { display: 'none' } : undefined}
      role="dialog"
      aria-modal="true"
      aria-label="MCP servers"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className="mt-6 flex w-full max-w-[680px] max-h-[85vh] flex-col gn-modal-panel shadow-2xl"
      >
        {/* ── 顶部 Header ────────────────────────────────────── */}
        <header className="gn-modal-header justify-between py-2.5">
          <div className="flex items-center gap-2.5">
            <div className="flex items-center gap-1.5">
              <Wrench size={15} className="text-gn-blue" aria-hidden />
              <span className="text-[13px] font-bold tracking-tight text-gn-fg">{codex ? 'MCP 服务器' : 'MCP servers'}</span>
            </div>
            <div className="gn-mcp-count flex items-center gap-1.5 text-[11px] text-gn-muted">
              <span className="rounded bg-gn-bg-highlight px-1.5 py-0.5 font-medium text-gn-fg2">
                {rows.length} 个服务器
              </span>
              {rows.length > 0 && (
                <span className="hidden sm:inline">
                  · {stats.connected} 就绪 · {stats.totalTools} 工具
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void refreshList()}
              disabled={listLoading}
              className="flex items-center gap-1 rounded border border-gn-prompt-border/70 bg-gn-bg-dark/60 px-2 py-1 text-[11px] text-gn-muted transition-colors hover:border-gn-prompt-border hover:bg-gn-bg-highlight hover:text-gn-fg disabled:opacity-50"
              title="重新读取 host 的 MCP 配置"
            >
              <RefreshCw size={12} className={listLoading ? 'animate-spin' : ''} aria-hidden />
              <span className="gn-mcp-refresh">{listLoading ? '刷新中…' : '刷新列表'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="rounded p-1 text-gn-muted transition-colors hover:bg-gn-bg-highlight hover:text-gn-fg"
              aria-label="关闭"
              title="关闭 (Esc)"
            >
              <X size={15} aria-hidden />
            </button>
          </div>
        </header>

        {/* ── 连接中进度横幅 ─────────────────────────────────── */}
        {mcpInit && !(mcpInit.total > 0 && mcpInit.connected >= mcpInit.total) ? (
          <div className="border-b border-gn-prompt-border/50 bg-gn-bg-dark/80 px-4 py-2">
            <div className="flex items-center justify-between text-[11.5px]">
              <div className="flex items-center gap-2">
                <span className="h-2 w-2 shrink-0 rounded-full bg-gn-yellow animate-pulse" />
                <span className="font-medium text-gn-fg2">
                  {mcpInit.total > 0
                    ? `MCP 初始化中 · ${mcpInit.connected}/${mcpInit.total} 已连接`
                    : 'MCP 初始化中…（等待服务器计数）'}
                </span>
              </div>
              {mcpInit.total > 0 && (
                <span className="font-mono text-[10.5px] text-gn-muted">
                  {Math.round((mcpInit.connected / mcpInit.total) * 100)}%
                </span>
              )}
            </div>
            {mcpInit.total > 0 && (
              <div className="mt-1.5 h-1 w-full overflow-hidden rounded-full bg-gn-bg-highlight">
                <div
                  className="h-full rounded-full bg-gn-yellow transition-[width] duration-300"
                  style={{
                    width: `${Math.min(100, Math.round((mcpInit.connected / mcpInit.total) * 100))}%`,
                  }}
                />
              </div>
            )}
          </div>
        ) : null}

        {/* ── 全局错误/提示条 ───────────────────────────────── */}
        {listError ? (
          <div className="border-b border-gn-prompt-border/50 bg-gn-diff-del-bg/30 px-4 py-2 text-[11px] text-gn-red">
            {listError}
          </div>
        ) : null}

        {actionError ? (
          <div className="border-b border-gn-prompt-border/50 bg-gn-diff-del-bg/30 px-4 py-2 text-[11px] text-gn-red">
            {actionError}
          </div>
        ) : null}

        {/* ── 快速搜索过滤栏（多服务器时显示） ──────────────── */}
        {rows.length > 2 && (
          <div className="border-b border-gn-prompt-border/40 bg-gn-bg-dark/30 px-4 py-1.5">
            <div className="relative flex items-center">
              <Search size={12} className="absolute left-2 text-gn-muted" aria-hidden />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="搜索 MCP 服务器名称、命令或工具…"
                className="w-full rounded border border-gn-prompt-border/60 bg-gn-bg-base/70 py-1 pr-7 pl-6.5 text-[11px] text-gn-fg placeholder:text-gn-muted/70 outline-none focus:border-gn-prompt-border-active"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  className="absolute right-2 text-gn-muted hover:text-gn-fg"
                  title="清空搜索"
                >
                  <X size={12} />
                </button>
              )}
            </div>
          </div>
        )}

        {/* ── 服务器卡片列表区 ───────────────────────────────── */}
        <div className="flex-1 overflow-y-auto px-4 py-3 space-y-3">
          {subscriptions}
          {!listError && rows.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <Sliders size={32} className="text-gn-muted/40 mb-2" aria-hidden />
              <div className="text-[12.5px] font-medium text-gn-fg2">没有已配置的服务器</div>
              {manage && <div className="mt-1 text-[11px] text-gn-muted">
                点击下方「
                <Plus
                  size={11}
                  strokeWidth={2}
                  className="inline-block align-[-2px]"
                  aria-hidden
                />{' '}
                添加服务器」配置首个 MCP
              </div>}
            </div>
          ) : filteredRows.length === 0 ? (
            <div className="py-8 text-center text-[12px] text-gn-muted">
              未找到匹配「{searchQuery}」的 MCP 服务器
            </div>
          ) : (
            filteredRows.map((s) => (
              <McpServerCard
                key={s.name}
                row={s}
                paused={sessionPending}
                busy={busy}
                toolBusy={toolBusy}
                authResult={authResult}
                copiedCode={copiedCode}
                onCopyCode={copyAuthCode}
                collapsedTools={collapsedTools}
                onToggleTools={(name, collapsed) =>
                  setCollapsedTools((prev) => ({ ...prev, [name]: collapsed }))
                }
                query={query}
                onToggleServer={toggleServer}
                onAuthServer={authServer}
                onRefresh={refreshList}
                onAuthFinish={() => {
                  setAuthResult(current => current?.name === s.name ? null : current)
                  void refreshList()
                }}
                onRemoveServer={removeServer}
                onToggleTool={(server, tool, enabled) => void toggleTool(server, tool, enabled)}
                onQuickCallTool={quickCallTool}
                onQuickReadResource={read && !reading ? quickReadResource : undefined}
              />
            ))
          )}
        </div>

        {/* ── 底部调试与添加工具栏 ───────────────────────────── */}
        <footer className="gn-mcp-footer gn-modal-footer flex flex-col gap-2 bg-gn-bg-dark/40">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              {manage && <button
                type="button"
                aria-expanded={addOpen}
                onClick={() => {
                  setAddOpen((v) => {
                    const next = !v
                    if (next) {
                      setCallOpen(false)
                      setReadOpen(false)
                    }
                    return next
                  })
                  setFormError(undefined)
                }}
                className={`flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  addOpen
                    ? 'bg-gn-bg-highlight text-gn-fg'
                    : 'text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg'
                }`}
              >
                <Plus size={12} className={addOpen ? 'rotate-45 transition-transform' : 'transition-transform'} />
                <span>{addOpen ? '收起添加表单' : '添加服务器'}</span>
              </button>}

              {call && <button
                type="button"
                onClick={() => {
                  setCallOpen((v) => {
                    const next = !v
                    if (next) {
                      setAddOpen(false)
                      setReadOpen(false)
                    }
                    return next
                  })
                  setCallError(undefined)
                  setCallResult(undefined)
                }}
                className={`flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  callOpen
                    ? 'bg-gn-bg-highlight text-gn-fg'
                    : 'text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg'
                }`}
              >
                <Play size={11} />
                <span>{callOpen ? '收起调用工具' : '调用工具'}</span>
              </button>}

              {read && <button
                type="button"
                onClick={() => {
                  setReadOpen((v) => {
                    const next = !v
                    if (next) {
                      setAddOpen(false)
                      setCallOpen(false)
                    }
                    return next
                  })
                  setReadError(undefined)
                  setReadResult(undefined)
                }}
                className={`flex items-center gap-1.5 rounded px-2.5 py-1 text-[11px] font-medium transition-colors ${
                  readOpen
                    ? 'bg-gn-bg-highlight text-gn-fg'
                    : 'text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg'
                }`}
              >
                <Terminal size={11} />
                <span>{readOpen ? '收起读取资源' : '读取资源'}</span>
              </button>}
            </div>
          </div>

          {manage && addOpen && (
            <AddServerPanel
              form={form}
              setForm={setForm}
              addTransport={addTransport}
              setAddTransport={setAddTransport}
              onFillDsh={offerDsh && !listLoading && !rows.some(row => row.name === 'dsh_cua') ? fillDsh : undefined}
              detectingDsh={detectingDsh}
              formError={formError}
              adding={adding}
              paused={editPending}
              onClose={closeAddPanel}
              onSubmit={() => void submitAdd()}
            />
          )}

          {call && callOpen && (
            <CallToolPanel
              rows={rows}
              list={list}
              callForm={callForm}
              setCallForm={setCallForm}
              callError={callError}
              callResult={callResult}
              calling={calling}
              paused={!!call.idle && (!idle || editPending)}
              copiedResult={copiedResult}
              onCopyResult={copyResult}
              onClose={closeCallPanel}
              onSubmit={() => void submitCall()}
            />
          )}

          {read && readOpen && (
            <ReadResourcePanel
              rows={rows}
              readForm={readForm}
              setReadForm={setReadForm}
              readError={readError}
              readResult={readResult}
              reading={reading}
              copiedResult={copiedResult}
              onCopyResult={copyResult}
              onClose={closeReadPanel}
              onSubmit={() => void submitRead()}
            />
          )}
        </footer>
      </div>
    </div>
  )
}
