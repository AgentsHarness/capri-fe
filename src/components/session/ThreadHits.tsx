import { usePane } from '../../hooks/usePane'
import { useEffect, useRef, useState } from 'react'
import { native } from '../../api/rpc/native'
import { nativeFor } from '../../store/chat/native'
import { threadSearchFor, type ThreadHit } from '../../store/chat/threadSearch'

type Page = { data: ThreadHit[]; nextCursor?: string }

export function ThreadHits({ scope, query, onClose }: { scope: string; query: string; onClose?: () => void }) {
  const { paneScope } = usePane()
  const { runNative } = nativeFor(paneScope)
  const { selectThreadHit } = threadSearchFor(paneScope)
  const [hits, setHits] = useState<ThreadHit[]>([])
  const [next, setNext] = useState<string>()
  const [cursor, setCursor] = useState<string>()
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const controller = useRef<AbortController | null>(null)
  useEffect(() => {
    const reader = new AbortController()
    controller.current = reader
    const timer = window.setTimeout(async () => {
      try {
        const page = await runNative(scope, native.searchThread, { searchTerm: query, cursor, limit: 20 }, reader.signal) as Page
        if (reader.signal.aborted) return
        setHits(old => cursor ? [...old, ...page.data] : page.data)
        setNext(page.nextCursor)
      } catch (e) {
        if (!reader.signal.aborted) setError(String(e))
      } finally {
        if (!reader.signal.aborted) setBusy(false)
      }
    }, cursor ? 0 : 350)
    return () => { reader.abort(); window.clearTimeout(timer) }
  }, [runNative, scope, query, cursor])
  async function jump(hit: ThreadHit) {
    if (!controller.current || busy) return
    setBusy(true)
    setError('')
    try {
      if (await selectThreadHit(scope, hit, controller.current.signal)) onClose?.()
    } catch (e) { setError(String(e)) }
    finally { setBusy(false) }
  }
  return <div className="max-h-[55cqh] overflow-y-auto py-1 text-xs leading-relaxed text-gn-muted">
    {error && <div role="alert" className="py-2 text-gn-red">{error}</div>}
    {!error && !busy && !hits.length && <div className="py-3 text-center">本会话没有匹配的消息</div>}
    {hits.map((hit, i) => {
      const { start, end } = hit.snippetMatchRange
      return <button type="button" className="block w-full break-words border-b border-gn-prompt-border/40 px-2 py-2 text-left hover:bg-gn-bg-highlight"
        key={i} disabled={busy} onClick={() => void jump(hit)}>
        {hit.snippet.slice(0, start)}<strong className="text-gn-cyan">{hit.snippet.slice(start, end)}</strong>{hit.snippet.slice(end)}
      </button>
    })}
    {busy && <div role="status" className="py-2 text-center">加载中…</div>}
    {next && !busy && <button className="w-full py-2 text-gn-cyan" onClick={() => { setBusy(true); setCursor(next) }}>加载更多</button>}
  </div>
}
