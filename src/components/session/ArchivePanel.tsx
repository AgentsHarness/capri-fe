import { usePane } from '../../hooks/usePane'
import { useEffect, useState } from 'react'
import { Archive } from 'lucide-react'
import type { NativeSessionHit } from '../../api/types/session.payloads.generated'
import { archiveFor } from '../../store/chat/archive'
import { hostRuntimes, viewRuntime } from '../../store/chat/runtimes'
import { ModalShell } from '../panels/host/ModalShell'
import { ConfirmButton } from '../ui/ConfirmButton'

function dedupeArchiveRows(items: NativeSessionHit[]): NativeSessionHit[] {
  const indexById = new Map<string, number>()
  const out: NativeSessionHit[] = []
  for (const item of items) {
    if (!item?.sessionId) continue
    const existing = indexById.get(item.sessionId)
    if (existing === undefined) {
      indexById.set(item.sessionId, out.length)
      out.push(item)
    } else if ((item.updatedAt || '') > (out[existing].updatedAt || '')) {
      out[existing] = item
    }
  }
  return out
}

export function ArchivePanel() {
  const { useChatStore, useUiStore } = usePane()
  const hostId = useUiStore(s => s.overlay?.kind === 'archive' ? s.overlay.hostId : undefined)
  const ready = useChatStore(s => !!hostId && s.hostId === hostId && !s.guestIdentity && !!hostRuntimes(s))
  if (!hostId || !ready) return null
  return <ArchiveList key={hostId} hostId={hostId} />
}

function ArchiveList({ hostId }: { hostId: string }) {
  const { paneScope, surface, transport, useChatStore, useUiStore } = usePane()
  const { changeArchive } = archiveFor(paneScope)
  const close = useUiStore(s => s.closeOverlay)
  const runtimes = useChatStore(hostRuntimes)?.filter(r => r.available && r.capabilities.nativeArchive) ?? []
  const [choice, setChoice] = useState(() => viewRuntime(useChatStore.getState()))
  const runtime = runtimes.find(r => r.id === choice) ?? runtimes[0]
  const runtimeId = runtime?.id
  const [rows, setRows] = useState<NativeSessionHit[]>([])
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!surface.ownsKeys(event)) return
      if (event.key !== 'Escape' || event.isComposing || surface.query('dialog[open]')) return
      event.stopPropagation()
      close('archive')
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [surface, close])
  useEffect(() => {
    if (!runtimeId) { close('archive'); return }
    let cancelled = false
    setLoading(true)
    setRows([])
    setError('')
    transport.archivedSessions(runtimeId).then(items => {
      if (!cancelled) setRows(dedupeArchiveRows(items))
    }).catch(err => {
      if (!cancelled) setError(err instanceof Error ? err.message : String(err))
    }).finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [transport, close, runtimeId, attempt])
  const change = async (action: 'restore' | 'delete', { sessionId, runtimeId, cwd }: NativeSessionHit) => {
    if (busy || loading) return
    setBusy(true)
    try {
      if (await changeArchive(hostId, { action, sessionId, runtimeId, cwd })) {
        setRows(list => list.filter(item => item.sessionId !== sessionId))
      }
    } finally {
      setBusy(false)
    }
  }
  return (
    <ModalShell icon={Archive} title="已归档会话" onClose={() => close('archive')}
      refresh={{ loading, disabled: busy, onClick: () => setAttempt(v => v + 1) }}>
      <div className="px-4 pb-3 text-[12px] text-gn-fg">
        <div className="gn-filters flex flex-wrap items-center gap-1 py-2">
          {runtimes.map(r => (
            <button type="button" key={r.id} aria-pressed={runtimeId === r.id} disabled={busy}
              className="min-h-8 rounded px-3 text-gn-muted hover:text-gn-fg aria-pressed:bg-gn-bg-highlight aria-pressed:text-gn-fg"
              onClick={() => setChoice(r.id)}>{r.name}</button>
          ))}
        </div>
        {error && <p role="alert" className="py-2 text-gn-red">{error}</p>}
        {!error && !rows.length && <p role="status" className="py-2 text-gn-muted">{loading ? '正在读取归档…' : '暂无已归档会话'}</p>}
        <ul className="max-h-[60cqh] overflow-y-auto overscroll-contain" aria-busy={loading || busy}>
          {rows.map(row => (
            <li key={row.sessionId} className="flex items-center gap-2 border-t border-gn-prompt-border/60 py-3">
              <div className="min-w-0 flex-1">
                <p className="truncate" title={row.summary}>{row.summary || row.sessionId}</p>
                <p className="truncate text-[11px] text-gn-muted" title={row.cwd}>{row.updatedAt.slice(0, 10)} · {row.cwd}</p>
              </div>
              <button type="button" className="min-h-8 px-1 text-gn-cyan disabled:opacity-50" disabled={busy} onClick={() => void change('restore', row)}>恢复</button>
              {runtime?.capabilities.nativeDelete && (
                <ConfirmButton disabled={busy} className="min-h-8 px-1 text-gn-red disabled:opacity-50" action="永久删除"
                  message={'将从 ' + runtime.name + ' 永久删除「' + (row.summary || row.sessionId) + '」及其原生记录。删除后无法恢复。'}
                  onConfirm={() => void change('delete', row)}>永久删除</ConfirmButton>
              )}
            </li>
          ))}
        </ul>
      </div>
    </ModalShell>
  )
}
