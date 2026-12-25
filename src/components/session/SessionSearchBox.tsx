import { usePane } from '../../hooks/usePane'
import { native } from '../../api/rpc/native'
import { nativeScope } from '../../store/chat/native'
import { ThreadHits } from './ThreadHits'
import { feature, extensionScope } from '../../store/chat/extensions'
import { currentRuntime } from '../../store/chat/runtimes'
import { buildSessionRowIndex } from '../../store/chat/sessionRows'
import { useEffect, useRef, useState } from 'react'
import { Search, X } from 'lucide-react'
import type { SessionSearchHit } from '../../store/chat/runtimeFeatures'

// Search the loaded roster immediately, supplement it with native full-text
// hits only for the selected provider, and keep the roster title on overlap.
const DEBOUNCE_MS = 350
/** Hits per page (transport clamps to the agent's ≤100 window anyway). */
const PAGE_LIMIT = 20

type SearchResult = {
  scope: string
  query: string
  hits: SessionSearchHit[]
  loading?: boolean
  error?: string
  bootstrapping?: boolean
}

export function SessionSearchBox({
  onActive,
  onRequestClose,
}: {
  onActive: (active: boolean) => void
  /** 打开某条命中后收起整个搜索框（按钮化后的展开容器由父级卸载）。 */
  onRequestClose?: () => void
}) {
  const { transport, useChatStore } = usePane()
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<SearchResult>()
  const scope = useChatStore(extensionScope)
  const thread = useChatStore(s => nativeScope(s, native.searchThread))
  const [selection, setSelection] = useState<string>()
  const currentOnly = !!thread && thread === selection
  const fullText = useChatStore(s => feature(s, 'historySearch'))
  const searchRuntime = useChatStore(s => {
    const runtime = currentRuntime(s)
    return !s.guestIdentity && runtime?.capabilities.nativeHistorySearch ? runtime.id : undefined
  })
  const summaryOnly = useChatStore(s => currentRuntime(s)?.capabilities.historySummaryOnly)
  const sessions = useChatStore(s => s.sessions)
  const workspaces = useChatStore(s => s.workspaces)
  const inputRef = useRef<HTMLInputElement>(null)
  const trimmed = query.trim()
  const active = trimmed.length > 0
  const remote = result?.scope === scope && result.query === trimmed ? result : undefined
  const loading = (fullText || searchRuntime) && (!remote || remote.loading)
  const found = new Map<string, SessionSearchHit>()
  const rows = buildSessionRowIndex(sessions ?? [], workspaces ?? [])
  const needle = trimmed.toLowerCase()
  if (active && !currentOnly) for (const row of rows.values()) {
    const { sessionId, title, lastTurnSummary, cwd, updatedAt } = row
    if (![title, lastTurnSummary, cwd].some(value => value?.toLowerCase().includes(needle))) continue
    found.set(sessionId, { sessionId, cwd, summary: title || lastTurnSummary || '', updatedAt: updatedAt ?? '' })
  }
  if (fullText || searchRuntime) for (const hit of remote?.hits ?? []) {
    const row = rows.get(hit.sessionId)
    found.set(hit.sessionId, { ...hit, summary: row?.title || hit.summary || row?.lastTurnSummary || '', cwd: row?.cwd || hit.cwd })
  }
  const hits = [...found.values()]

  // 按钮化展开：挂载即聚焦，点开直接可打字。
  useEffect(() => {
    inputRef.current?.focus()
  }, [])

  useEffect(() => {
    onActive(active)
  }, [active, onActive])

  // Abort the previous reader even if the Host already sent some previews.
  useEffect(() => {
    setResult(undefined)
    if (currentOnly || !active || (!fullText && !searchRuntime)) {
      return
    }
    const controller = new AbortController()
    const current = () => !controller.signal.aborted && scope === extensionScope(useChatStore.getState())
    const target = { scope, query: trimmed }
    const t = window.setTimeout(() => {
      void (async () => {
        try {
          if (!current()) return
          const response = searchRuntime
            ? await transport.searchNativeHistory({ runtimeId: searchRuntime, query: trimmed, limit: PAGE_LIMIT }, controller.signal, hits => {
              if (current()) setResult({ ...target, hits, loading: true })
            })
            : await fullText!.search(trimmed, PAGE_LIMIT)
          if (current()) setResult({ ...target, ...response })
        } catch (e) {
          if (current()) setResult({ ...target, hits: [], error: e instanceof Error ? e.message : String(e) })
        }
      })()
    }, DEBOUNCE_MS)
    return () => { controller.abort(); window.clearTimeout(t) }
  }, [useChatStore, transport, active, trimmed, fullText, searchRuntime, scope, currentOnly])

  /** Open a hit — reset the search so the grouped list takes back over. */
  const openHit = (h: SessionSearchHit) => {
    setQuery('')
    setResult(undefined)
    onRequestClose?.()
    void useChatStore.getState().continueSession(h.sessionId, h.cwd || '')
  }

  return (
    <div className="gn-history-search border-b border-gn-prompt-border/60 px-2 py-1.5">
      {thread && <div className="mb-1 flex gap-1 text-xs">
        {['全部会话', '当前会话'].map((label, i) => <button key={label} type="button" aria-pressed={currentOnly === !!i}
          className="rounded px-2 py-1.5 text-gn-muted aria-pressed:bg-gn-bg-highlight aria-pressed:text-gn-fg"
          onClick={() => { setSelection(i ? thread : undefined); inputRef.current?.focus() }}>{label}</button>)}
      </div>}
      <div className="gn-session-search flex items-center gap-1.5 rounded border border-gn-prompt-border bg-gn-bg-dark px-2 py-1">
        <Search size={12} className="shrink-0 text-gn-muted" />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            // Esc clears (and never leaks to the busy-cancel flow below).
            if (e.key === 'Escape') {
              e.preventDefault()
              e.stopPropagation()
              setQuery('')
              inputRef.current?.blur()
            }
          }}
          placeholder={currentOnly ? '查找当前会话中的消息…'
            : searchRuntime && summaryOnly ? '搜索标题、目录及当前 Agent 的会话摘要…'
            : fullText || searchRuntime ? '搜索标题、目录及当前 Agent 的会话全文…' : '搜索已加载的标题与目录…'}
          spellCheck={false}
          className="min-w-0 flex-1 bg-transparent text-[12px] text-gn-fg outline-none placeholder:text-gn-gutter"
        />
        {active && (
          <button
            type="button"
            onClick={() => setQuery('')}
            className="shrink-0 rounded p-0.5 text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg"
            title="清空搜索"
          >
            <X size={12} />
          </button>
        )}
      </div>
      {active && currentOnly && <ThreadHits key={thread + trimmed} query={trimmed} scope={thread} onClose={onRequestClose} />}
      {active && !currentOnly && (
        <div className="pt-1">
          {loading && hits.length === 0 ? (
            <div className="py-3 text-center text-[12px] text-gn-muted">
              搜索「{trimmed}」…
            </div>
          ) : remote?.error && !hits.length ? (
            <div className="py-3 text-center text-[12px] text-gn-red">
              搜索失败 · {remote.error}
            </div>
          ) : hits.length === 0 ? (
            <div className="py-3 text-center text-[12px] text-gn-muted">
              {remote?.bootstrapping ? '搜索索引正在建立，暂无结果 — 稍后重试' : '没有匹配的会话'}
            </div>
          ) : (
            <div className="gn-no-scrollbar max-h-[60cqh] overflow-y-auto">
              {hits.map((h) => (
                <button
                  key={h.sessionId}
                  type="button"
                  onClick={() => openHit(h)}
                  className="block w-full border-b border-gn-prompt-border/40 px-2.5 py-1.5 text-left hover:bg-gn-bg-highlight"
                  title={h.cwd ? `打开会话（${h.cwd}）` : '打开会话'}
                >
                  <span className="block truncate text-[12px] leading-snug text-gn-fg">
                    {h.summary || h.sessionId.slice(0, 8)}
                  </span>
                  {h.snippet && (
                    <span className="mt-0.5 block break-all text-[11px] leading-snug text-gn-muted">
                      {h.snippet}
                    </span>
                  )}
                  <span className="mt-0.5 block truncate font-mono text-[10px] text-gn-gutter">
                    {formatStamp(h.updatedAt)}
                    {h.cwd ? ` · ${tailPath(h.cwd)}` : ''}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

/** updatedAt (epoch s/ms or ISO) → "MM-DD HH:mm"; unparseable → verbatim. */
function formatStamp(ts: string): string {
  if (!ts) return ''
  const n = Number(ts)
  const d =
    Number.isFinite(n) && n > 0 ? new Date(n < 1e12 ? n * 1000 : n) : new Date(ts)
  if (Number.isNaN(d.getTime())) return ts
  const p = (x: number) => String(x).padStart(2, '0')
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

/** Last two path segments (workspace tail) for the row meta line. */
function tailPath(cwd: string): string {
  const parts = cwd.split('/').filter(Boolean)
  return parts.slice(-2).join('/') || cwd
}
