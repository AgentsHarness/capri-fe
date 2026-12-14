import { useEffect, useRef, useState } from 'react'
import { ChevronRight, CopyPlus, GitFork, GitBranch, Minimize2, X } from 'lucide-react'
import { transport } from '../../api/client'
import type { BranchMessage, BranchNode } from '../../api/rpc/runtimes'
import { useChatStore } from '../../store/chat'
import { sessionCapability, viewRuntime } from '../../store/chat/runtimes'
import { useUiStore } from '../../store/ui'
import { openBranches } from '../../commands/runtime'
import { InfoModalState } from './InfoModalShell'

const actionClass = 'inline-flex min-h-7 items-center gap-1.5 rounded px-2 py-1 text-[12px] text-gn-fg2 hover:bg-gn-bg-highlight hover:text-gn-cyan disabled:opacity-50'

export function SessionActions({ sessionId }: { sessionId?: string }) {
  const active = useChatStore((s) => !!sessionId && s.sessionId === sessionId && !s.guestIdentity)
  const fork = useChatStore((s) => viewRuntime(s) !== 'grok' && sessionCapability(s, 'fork'))
  const clone = useChatStore((s) => sessionCapability(s, 'clone'))
  const compact = useChatStore((s) => sessionCapability(s, 'compact'))
  const busy = useChatStore((s) => s.conn !== 'ready' || s.historyLoading || s.historyLoadingMore || s.compaction?.sessionId === sessionId)
  if (!active || !(fork || clone || compact)) return null
  const run = (action: 'clone' | 'compact') => {
    useUiStore.getState().closeOverlay()
    const st = useChatStore.getState()
    if (action === 'clone') void st.forkSession()
    else void st.compactSession()
  }
  return (
    <div className="flex flex-wrap items-center gap-1 border-b border-gn-prompt-border px-2 py-1.5">
      {fork && <button type="button" className={actionClass} onClick={() => openBranches()}><GitFork size={13} />会话分支</button>}
      {clone && <button type="button" className={actionClass} disabled={busy} onClick={() => run('clone')}><CopyPlus size={13} />复制会话</button>}
      {compact && <button type="button" className={actionClass} disabled={busy} onClick={() => run('compact')}><Minimize2 size={13} />压缩上下文</button>}
    </div>
  )
}

const roleNames: Record<string, string> = { user: '提问', assistant: '回复', compaction: '压缩', bashExecution: '命令', toolResult: '工具' }

export function SessionBranches() {
  const overlay = useUiStore((s) => s.overlay)
  const sessionId = useChatStore((s) => s.sessionId)
  const hostId = useChatStore((s) => s.hostId)
  const canTree = useChatStore((s) => sessionCapability(s, 'branchTree'))
  const busy = useChatStore((s) => s.conn !== 'ready' || s.historyLoading || s.historyLoadingMore || s.compaction?.sessionId === sessionId)
  const tab = overlay?.kind === 'branches' && overlay.sessionId === sessionId ? overlay.tab : undefined
  const [items, setItems] = useState<(BranchMessage | BranchNode)[]>([])
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(false)
  const [retry, setRetry] = useState(0)
  const panel = useRef<HTMLDivElement>(null)
  const close = () => useUiStore.getState().closeOverlay('branches')
  useEffect(() => {
    if (!tab || !sessionId) return
    let active = true
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      close()
    }
    window.addEventListener('keydown', onKey, true)
    panel.current?.focus()
    setItems([])
    setLoading(true)
    setError(undefined)
    void transport.sessionBranch(sessionId, tab).then((data) => {
      if (!active) return
      const rows = tab === 'tree' ? data.tree : data.messages
      if (!Array.isArray(rows)) throw new Error('无法读取分支记录')
      setItems(rows)
    }).catch((e: unknown) => {
      if (active) setError(e instanceof Error ? e.message : '读取失败')
    }).finally(() => { if (active) setLoading(false) })
    return () => {
      active = false
      window.removeEventListener('keydown', onKey, true)
    }
  }, [tab, sessionId, hostId, retry])
  if (!tab) return null
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center gn-modal-dim p-4" role="dialog" aria-label="会话分支" aria-modal="true"
      onMouseDown={(e) => { if (e.target === e.currentTarget) close() }}>
      <div ref={panel} tabIndex={-1} className="gn-modal-panel mt-8 flex max-h-[80dvh] w-full max-w-[520px] flex-col">
        <header className="gn-modal-header">
          <GitBranch size={15} className="text-gn-cyan" />
          <span className="text-[13px] font-bold text-gn-fg">会话分支</span>
          <button type="button" className={`${actionClass} ml-auto`} aria-label="关闭" onClick={close}><X size={15} /></button>
        </header>
        <div className="border-b border-gn-prompt-border px-3 py-2">
          {canTree && (['list', 'tree'] as const).map((key) => (
            <button key={key} type="button" className={`${actionClass} aria-pressed:bg-gn-bg-highlight aria-pressed:text-gn-cyan`}
              aria-pressed={key === tab} onClick={() => openBranches(key)}>{key === 'list' ? '历史提问' : '分支树'}</button>
          ))}
          <p className="px-2 pt-1.5 text-[11px] leading-relaxed text-gn-muted">
            {busy ? '请在当前回合结束后创建分支。' : '选择提问，保留此前的对话，并将提问填回草稿。原会话会保留。'}
          </p>
        </div>
        <div className="min-h-0 overflow-y-auto overscroll-contain p-1.5">
          <InfoModalState loading={loading} error={error} empty={!items.length} emptyText="还没有可用的分支记录" onRetry={() => setRetry((n) => n + 1)}>
            {items.map((item, i) => {
              const node = 'role' in item ? item : undefined
              const forkable = !node || node.forkable
              return <button type="button" key={item.entryId} disabled={!forkable || busy}
                className="group flex w-full min-w-0 items-start gap-2 rounded px-2 py-2 text-left text-[12px] text-gn-fg2 enabled:hover:bg-gn-bg-highlight enabled:hover:text-gn-cyan"
                style={{ paddingLeft: 8 + Math.min(6, node?.depth ?? 0) * 12 }}
                onClick={() => { close(); void useChatStore.getState().forkSession({ entryId: item.entryId }) }}>
                <span className="shrink-0 font-mono text-[11px] text-gn-muted">{node ? roleNames[node.role] ?? node.role : `#${i + 1}`}</span>
                <span className="min-w-0 flex-1 break-words [overflow-wrap:anywhere]">
                  {node?.label && <span className="mr-1.5 text-gn-magenta">{node.label}</span>}
                  <span className="line-clamp-2 whitespace-pre-wrap">{item.text || '…'}</span>
                </span>
                {node?.leaf && <span className="shrink-0 text-[10px] text-gn-teal">当前</span>}
                {forkable && <ChevronRight size={14} className="mt-0.5 shrink-0 text-gn-muted group-hover:text-gn-cyan" />}
              </button>
            })}
          </InfoModalState>
        </div>
      </div>
    </div>
  )
}
