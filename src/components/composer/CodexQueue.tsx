import { usePane } from '../../hooks/usePane'
import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { native } from '../../api/rpc/native'
import { usePendingAction } from '../../hooks/usePendingAction'
import { nativeFor, nativeAllowed, nativeScope } from '../../store/chat/native'
import { currentRuntime } from '../../store/chat/runtimes'
import { turnIsLive } from '../../store/chat/turnStatus'

type Submission = { id: string; input: Array<{ type: string; text?: string; name?: string }> }

export function CodexQueue() {
  const { useChatStore } = usePane()
  const scope = useChatStore(s =>
    currentRuntime(s)?.id === 'codex' ? nativeScope(s, native.submissions) : undefined,
  )
  return scope ? <Submissions key={scope} scope={scope} /> : null
}

function Submissions({ scope }: { scope: string }) {
  const { paneScope, pushToast, useChatStore } = usePane()
  const { runNative } = nativeFor(paneScope)
  const live = useChatStore(turnIsLive)
  const canDelete = useChatStore(s =>
    currentRuntime(s)?.id === 'codex' && nativeAllowed(s, native.removeSubmission),
  )
  const [rows, setRows] = useState<Submission[]>([])
  const [revision, setRevision] = useState(0)
  const [error, setError] = useState('')
  const { busy, run } = usePendingAction()
  useEffect(() => {
    const isCurrent = () => {
      const state = useChatStore.getState()
      return currentRuntime(state)?.id === 'codex' && nativeScope(state, native.submissions) === scope
    }
    if (!isCurrent()) return
    const controller = new AbortController()
    const { signal } = controller
    const refresh = () => {
      if (!signal.aborted && isCurrent()) setRevision(n => n + 1)
    }
    let timer: number | undefined
    const read = async () => {
      const list: Submission[] = []
      let cursor: string | undefined
      do {
        if (signal.aborted || !isCurrent()) return
        const page = await runNative(scope, native.submissions, { limit: 100, cursor }, signal) as { data: Submission[]; nextCursor?: string }
        if (signal.aborted || !isCurrent()) return
        list.push(...page.data)
        cursor = page.nextCursor
      } while (cursor)
      setRows(list)
      setError('')
      if (list.length) timer = window.setTimeout(refresh, 15000)
    }
    void read().catch(error => { if (!signal.aborted && isCurrent()) setError(String(error)) })
    window.addEventListener('focus', refresh)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [runNative, scope, live, revision, useChatStore])
  if (!rows.length) return null
  return <div className="max-h-28 overflow-y-auto border-t border-gn-prompt-border/50 px-2 text-xs" aria-label="Codex 待发队列">
    {error && <button className="text-gn-red" onClick={() => setRevision(n => n + 1)}>刷新失败 · 重试</button>}
    {rows.map(row => {
      const label = row.input.map(b => b.text || b.name || '[附件]').join(' ')
      return <div className="flex min-h-8 items-center gap-2" key={row.id}>
        <span className="shrink-0 text-gn-muted">Codex 待发</span>
        <span className="min-w-0 flex-1 truncate text-gn-fg" title={label}>{label}</span>
        {canDelete && <button className="p-2 text-gn-muted hover:text-gn-red" disabled={busy || !!error}
          title="移出 Codex 队列" aria-label={'移出 Codex 队列 ' + label} onClick={() => void run(row.id, async () => {
            const state = useChatStore.getState()
            if (currentRuntime(state)?.id !== 'codex' || nativeScope(state, native.submissions) !== scope) return
            try {
              await runNative(scope, native.removeSubmission, { queuedSubmissionId: row.id })
              setRows(old => old.filter(item => item.id !== row.id))
            } catch (error) { pushToast(String(error), { type: 'error' }) }
            setRevision(n => n + 1)
          })}><X size={14} /></button>}
      </div>
    })}
  </div>
}
