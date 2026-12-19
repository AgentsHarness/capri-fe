import { usePane } from '../../../hooks/usePane'
import { useEffect, useMemo, useRef, useState } from 'react'
import { RefreshCw, Search, Server, X } from 'lucide-react'
import type { McpListServer } from '../../../api/transport'
import { usePendingAction } from '../../../hooks/usePendingAction'
import { isMcpConnected, rowMatchesQuery, serverGroup, toolCountOf, type McpRow } from '../../../lib/mcpPanel'
import { commandAccess } from '../../../store/chat/commandAccess'
import { extensionScope, feature } from '../../../store/chat/extensions'
import { hasPendingInteraction } from '../../../store/chat/pending'
import { McpServerCard } from './mcp/McpServerCard'

const iconButton = 'inline-flex size-8 shrink-0 items-center justify-center rounded text-gn-fg2 hover:bg-gn-bg-highlight hover:text-gn-fg disabled:opacity-50'

export function McpPanel({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { surface, useChatStore } = usePane()
  const sessionList = useChatStore(state => !!feature(state, 'mcp')?.session)
  const manage = useChatStore(state => feature(state, 'manageMcp'))
  const idle = useChatStore(state => commandAccess(state).idle)
  const pending = usePendingAction()
  const responding = useChatStore(hasPendingInteraction)
  const mcpServers = useChatStore(state => state.mcpServers)
  const mcpInit = useChatStore(state => state.mcpInit)
  const mcpVersion = useChatStore(state => state.mcpVersion)
  const scope = useChatStore(extensionScope)
  const mcpList = useChatStore(state => state.mcpList)
  const syncMcpServers = useChatStore(state => state.syncMcpServers)
  const panelRef = useRef<HTMLDivElement>(null)
  const [list, setList] = useState<McpListServer[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string>()
  const [toggleError, setToggleError] = useState<string>()
  const [refresh, setRefresh] = useState(0)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('all')

  useEffect(() => {
    if (!open) return
    setList([])
    setToggleError(undefined)
    panelRef.current?.focus()
  }, [open, scope])

  useEffect(() => {
    if (!open) return
    let cancelled = false
    const current = () => !cancelled && extensionScope(useChatStore.getState()) === scope
    async function load() {
      setLoading(true)
      setError(undefined)
      try {
        const servers = await mcpList()
        if (!current()) return
        setList(servers)
        void syncMcpServers(servers)
      } catch (reason) {
        if (current()) setError(reason instanceof Error ? reason.message : String(reason))
      } finally {
        if (current()) setLoading(false)
      }
    }
    void load()
    return () => { cancelled = true }
  }, [useChatStore, open, scope, refresh, mcpVersion, mcpList, syncMcpServers])

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent) => {
      if (!surface.ownsKeys(event)) return
      if (event.key !== 'Escape' || event.isComposing || hasPendingInteraction(useChatStore.getState()) ||
          surface.query('dialog.gn-confirm[open]')) return
      event.preventDefault()
      event.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [surface, useChatStore, open, onClose])

  const rows = useMemo(() => {
    if (sessionList) return list
    const merged = new Map<string, McpRow>(mcpServers.map(server => [server.name, server]))
    for (const item of list) {
      const event = merged.get(item.name)
      merged.set(item.name, {
        ...event, ...item,
        status: event?.status ?? item.status,
        source: event?.source ?? item.source,
        tools: item.tools ?? event?.tools,
      })
    }
    return [...merged.values()]
  }, [mcpServers, list, sessionList])

  if (!open) return null
  const query = search.trim().toLowerCase()
  const matches = rows.filter(row =>
    (filter === 'all' || serverGroup(row) === filter) && (!query || rowMatchesQuery(row, query)))
  const connected = rows.filter(isMcpConnected)
  const count = connected.reduce((total, row) => total + (toolCountOf(row) ?? 0), 0)
  const initializing = mcpInit && (!mcpInit.total || mcpInit.connected < mcpInit.total)
  const locked = loading || pending.busy || (!!manage?.idle && !idle)

  function toggle(server: string, enabled: boolean, tool?: string) {
    if (locked || !manage || extensionScope(useChatStore.getState()) !== scope) return
    void pending.run(JSON.stringify([server, tool]), async () => {
      setToggleError(undefined)
      try {
        const state = useChatStore.getState()
        if (tool) await state.mcpToggleTool(server, tool, enabled)
        else await state.mcpToggle(server, enabled)
      } catch (reason) {
        if (extensionScope(useChatStore.getState()) !== scope) return
        const message = reason instanceof Error ? reason.message : String(reason)
        setToggleError((enabled ? '启用' : '禁用') + '「' + (tool || server) + '」失败：' + message)
        setRefresh(value => value + 1)
      }
    })
  }

  return (
    <div className="gn-modal-dim fixed inset-0 z-50 flex items-center justify-center p-2 sm:p-4"
      style={responding ? { display: 'none' } : undefined} role="dialog" aria-modal="true" aria-label="MCP 服务器"
      onMouseDown={event => { if (event.target === event.currentTarget) onClose() }}>
      <div ref={panelRef} tabIndex={-1}
        className="gn-modal-panel flex max-h-[min(85cqh,760px)] w-full min-w-0 max-w-[680px] flex-col shadow-2xl">
        <header className="gn-modal-header justify-between py-2.5">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
            <span className="flex items-center gap-2 whitespace-nowrap text-[14px] font-bold text-gn-fg">
              <Server size={16} aria-hidden className="text-gn-blue" />MCP 服务器
            </span>
            {rows.length > 0 && <span className="whitespace-nowrap text-[12px] text-gn-fg2">
              {connected.length}/{rows.length} 已连接{count > 0 && ' · ' + count + ' 个工具'}
            </span>}
          </div>
          <div className="flex items-center gap-1">
            <button type="button" onClick={() => { setToggleError(undefined); setRefresh(value => value + 1) }}
              aria-label="刷新列表" title="刷新列表" disabled={loading || pending.busy} className={iconButton}>
              <RefreshCw size={15} className={loading ? 'animate-spin' : ''} aria-hidden />
            </button>
            <button type="button" onClick={onClose} className={iconButton} aria-label="关闭" title="关闭 (Esc)">
              <X size={16} aria-hidden />
            </button>
          </div>
        </header>
        {initializing && <div role="status" className="px-3 pt-3 text-[12px] text-gn-muted sm:px-5">
          MCP 初始化中{mcpInit.total > 0 && ' · ' + mcpInit.connected + '/' + mcpInit.total + ' 已连接'}
          {mcpInit.total > 0 && <progress className="mt-1 block h-1 w-full" value={mcpInit.connected} max={mcpInit.total} />}
        </div>}
        {(rows.length > 0 || search || filter !== 'all') && (
          <div className="flex shrink-0 items-center gap-2 px-3 pt-3 sm:px-5">
            <div className="relative flex min-w-0 flex-1 items-center">
              <Search size={15} className="pointer-events-none absolute left-2.5 text-gn-muted" aria-hidden />
              <input type="search" aria-label="搜索服务器、工具或资源" placeholder="搜索服务、工具、资源"
                value={search} onChange={event => setSearch(event.target.value)}
                className="h-9 w-full min-w-0 rounded border border-gn-prompt-border bg-gn-bg-dark/40 pr-2 pl-8 text-base text-gn-fg outline-none placeholder:text-gn-muted focus:border-gn-prompt-border-active sm:text-[12px]" />
            </div>
            <select value={filter} aria-label="服务器状态" onChange={event => setFilter(event.target.value)}
              className="h-9 rounded border border-gn-prompt-border bg-gn-bg-dark/40 px-2 text-base text-gn-fg2 sm:text-[12px]">
              <option value="all">全部状态</option>
              <option value="ready">就绪</option>
              <option value="attention">待处理</option>
              <option value="disabled">已禁用</option>
              <option value="other">其他状态</option>
            </select>
          </div>
        )}
        {manage?.idle && !idle && <p className="px-3 pt-2 text-[12px] text-gn-muted sm:px-5">会话空闲后可切换启用状态</p>}
        {(error || toggleError) && <div role="alert" className="mx-3 mt-2 max-h-24 overflow-auto break-all rounded bg-gn-diff-del-bg/30 px-3 py-2 text-[12px] text-gn-red sm:mx-5">
          {toggleError && <p>{toggleError}</p>}
          {error && <p>{error}</p>}
        </div>}
        <div className="min-h-0 overflow-y-auto overscroll-contain px-3 pb-2 sm:px-5" aria-busy={loading}>
          {!rows.length && !error && (
            <p role="status" className="py-10 text-center text-[13px] text-gn-muted">
              {loading ? '正在加载 MCP 服务器…' : '没有已配置的服务器'}
            </p>
          )}
          {rows.length > 0 && !matches.length && (
            <div className="flex flex-col items-center gap-2 py-10 text-[12px] text-gn-muted">
              没有匹配的服务器
              <button type="button" onClick={() => { setSearch(''); setFilter('all') }}
                className="rounded px-3 py-2 text-gn-cyan hover:bg-gn-bg-highlight">清除筛选</button>
            </div>
          )}
          {matches.map(row => (
            <McpServerCard key={row.name} row={row} query={query} locked={locked}
              isPending={tool => pending.isPending(JSON.stringify([row.name, tool]))}
              onToggle={manage ? enabled => toggle(row.name, enabled) : undefined}
              onToggleTool={manage?.toggleTool ? (tool, enabled) => toggle(row.name, enabled, tool) : undefined} />
          ))}
        </div>
      </div>
    </div>
  )
}
