import { usePane } from '../../hooks/usePane'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { History, X } from 'lucide-react'
import { RewindModeValues as modes } from '../../api/types/session.payloads.generated'
import type { RewindExecuteResult, RewindMode, RewindPoint } from '../../api/types/sessions'
import { branchAccess } from '../../store/chat/commandAccess'
import { workspaceScope } from '../../store/chat/workspace'

const labels: Record<RewindMode, string> = { conversation_only: '仅对话', files_only: '仅文件', all: '对话和文件' }
const conflicts: Record<string, string> = {
  modified_externally: '外部修改', deleted_externally: '外部删除', created_externally: '外部新建',
  unverified: '当前内容与原生快照无法核对',
}
const button = 'min-h-8 rounded px-3 text-xs text-gn-fg2 hover:bg-gn-bg-highlight disabled:opacity-40'

export function RewindPicker() {
  const { useChatStore, useUiStore } = usePane()
  const close = useCallback(() => useUiStore.getState().closeOverlay('rewind'), [useUiStore])
  const overlay = useUiStore(s => s.overlay)
  const scope = useChatStore(workspaceScope)
  const guest = useChatStore(s => !!s.guestIdentity)
  const stale = overlay?.kind === 'rewind' && (guest || overlay.scope !== scope)
  useEffect(() => { if (stale) close() }, [close, stale])
  if (overlay?.kind !== 'rewind' || stale) return null
  return <Picker key={scope} scope={scope} />
}

function Picker({ scope }: { scope: string }) {
  const { pushToast, surface, useChatStore, useUiStore } = usePane()
  const close = useCallback(() => useUiStore.getState().closeOverlay('rewind'), [useUiStore])
  const grants = useChatStore(useShallow(s => branchAccess(s).modes))
  const available = modes.some(mode => grants[mode])
  const [points, setPoints] = useState<RewindPoint[]>([])
  const [cursor, setCursor] = useState(0)
  const [point, setPoint] = useState<RewindPoint>()
  const [mode, setMode] = useState<RewindMode>('conversation_only')
  const [preview, setPreview] = useState<RewindExecuteResult>()
  const [confirmed, setConfirmed] = useState(false)
  const [loading, setLoading] = useState(false)
  const [writing, setWriting] = useState(false)
  const [error, setError] = useState<string>()
  const [attempt, setAttempt] = useState(0)
  const [outcome, setOutcome] = useState<RewindExecuteResult>()
  const dialog = useRef<HTMLDivElement>(null)
  const owner = useRef(useUiStore.getState().overlay)
  const current = useCallback(() => useUiStore.getState().overlay === owner.current && workspaceScope(useChatStore.getState()) === scope, [useChatStore, useUiStore, scope])
  const allowed = (p: RewindPoint) => modes.filter(m => grants[m] && (m === 'conversation_only' || p.hasFileChanges))
  const files = mode !== 'conversation_only'
  const conflict = !!preview?.conflicts?.length
  const canExecute = !!point && available && allowed(point).includes(mode) && !writing && !error && !loading &&
    (!files || !!preview?.previewId) && (!conflict || confirmed)
  const readList = available && !writing && !outcome && !point && !error && !points.length

  useEffect(() => {
    if (!readList) return
    let active = true
    setPoint(undefined)
    setPreview(undefined)
    setLoading(true)
    setCursor(0)
    dialog.current?.focus()
    // Even listing checkpoints reserves the native session. Skip a mount
    // discarded by Strict Mode before issuing the exclusive read.
    queueMicrotask(() => {
      if (!active || !current()) return
      void useChatStore.getState().rewindPoints().then(rows => {
        if (!active || !current()) return
        setLoading(false)
        setPoints([...rows].sort((a, b) => b.index - a.index))
      }).catch(e => {
        if (!active || !current()) return
        setLoading(false)
        setError(String(e))
      })
    })
    return () => { active = false }
  }, [useChatStore, readList, attempt, current])

  const chooseMode = (next: RewindMode) => {
    setConfirmed(false)
    setPreview(undefined)
    setMode(next)
    setError(undefined)
  }
  const choose = (p: RewindPoint) => {
    const first = allowed(p)[0]
    if (!first) return
    chooseMode(first)
    setPoint(p)
  }
  const back = () => {
    setPoint(undefined)
    chooseMode('conversation_only')
  }
  useEffect(() => {
    if (point && !writing && !outcome && !grants[mode]) {
      setPoint(undefined)
      setConfirmed(false)
      setPreview(undefined)
    }
  }, [point, writing, outcome, grants, mode])
  useEffect(() => {
    if (!point || !files || writing || !grants[mode] || error || outcome) return
    let active = true
    setLoading(true)
    void useChatStore.getState().rewindPreview(point, mode).then(result => {
      if (active && current()) setPreview(result)
    }).catch(e => { if (active && current()) setError(String(e)) }).finally(() => { if (active) setLoading(false) })
    return () => { active = false; setLoading(false) }
  }, [useChatStore, point, mode, files, writing, grants, current, error, outcome])

  useLayoutEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!surface.ownsKeys(event)) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        if (!writing) close()
        return
      }
      if (point || writing || loading || outcome || error || !available || !points.length) return
      if (event.key === 'Enter' && !event.repeat) choose(points[cursor])
      else if (event.key === 'ArrowDown' || event.key === 'j') setCursor(Math.min(cursor + 1, points.length - 1))
      else if (event.key === 'ArrowUp' || event.key === 'k') setCursor(Math.max(cursor - 1, 0))
      else return
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  })
  useEffect(() => {
    dialog.current?.querySelector('[aria-current="true"]')?.scrollIntoView?.({ block: 'nearest' })
  }, [cursor])

  const execute = async () => {
    if (!canExecute || !point || !current()) return
    setWriting(true)
    try {
      const result = await useChatStore.getState().rewindExecute(point, mode, preview?.previewId, confirmed)
      if (!current()) return
      if (result.warning || files) setOutcome(result)
      else { pushToast('已回退对话'); close() }
    } catch (e) {
      if (current()) {
        setError(String(e))
        setPreview(undefined)
        setConfirmed(false)
      }
    } finally { setWriting(false) }
  }

  return <div role="dialog" aria-modal="true" aria-label="原地回退" className="fixed inset-0 z-50 flex items-start justify-center gn-modal-dim p-4"
    onMouseDown={e => { if (e.target === e.currentTarget && !writing) close() }}>
    <div ref={dialog} tabIndex={-1} className="gn-modal-panel mt-8 flex max-h-[80cqh] w-full max-w-[540px] flex-col text-[13px] text-gn-fg2">
      <header className="gn-modal-header">
        <History size={15} className="text-gn-cyan" /><strong>原地回退</strong>
        <button type="button" className={`${button} ml-auto`} aria-label="关闭" disabled={writing} onClick={close}><X size={15} /></button>
      </header>
      <div className="min-h-0 space-y-3 overflow-y-auto overscroll-contain p-3">
        {writing ? <p role="status">正在回退，请等待原生结果…</p> : outcome ? <>
          <p role="status">{outcome.warning || `已完成${labels[mode]}回退，已核实 ${outcome.revertedFiles?.length ?? 0} 个文件。`}</p>
          {outcome.revertedFiles?.map(path => <div key={path} className="break-all font-mono text-xs">{path}</div>)}
          <button type="button" className={button} onClick={close}>知道了</button>
        </> : !available ? <p>当前会话暂时无法回退，请等待会话空闲。</p> : <>
          {error && <div role="alert" className="break-words text-gn-red">{error} <button className={button} onClick={() => { back(); setPoints([]); setAttempt(n => n + 1) }}>重新读取</button></div>}
          {!point ? <>
            <p>选择要回到哪一轮开始前。回退直接修改当前会话或工作区，无法自动撤销。</p>
            {loading ? <p>正在读取回退点…</p> : !points.length ? <p>暂无回退点</p> : points.map((p, i) => <button
              type="button" key={p.entryId ?? p.index} disabled={!allowed(p).length || !!error} aria-current={cursor === i}
              className="flex w-full items-start gap-2 rounded p-2 text-left aria-current:bg-gn-bg-highlight hover:text-gn-cyan disabled:opacity-40"
              onClick={() => choose(p)}>
              <span className="text-gn-muted">#{p.index + 1}</span>
              <span className="line-clamp-2 flex-1 break-words">{p.summary || '无文字预览'}</span>
              <span className="text-xs text-gn-muted">{p.hasFileChanges ? '此轮起有快照' : '仅对话'}</span>
            </button>)}
          </> : <>
            <p className="break-words">第 {point.index + 1} 轮开始前 · {point.summary}</p>
            <fieldset className="flex flex-wrap gap-4">
              <legend className="mb-2 font-bold">回退范围</legend>
              {allowed(point).map(m => <label key={m}><input type="radio" name="rewind-mode" checked={m === mode} onChange={() => chooseMode(m)} /> {labels[m]}</label>)}
            </fieldset>
            <p>{mode === 'files_only' ? '保留全部对话和当前草稿。' : '移除所选轮及之后的对话，原生返回的提问将填回草稿。'}
              {files ? '从所选轮起按快照覆盖或删除文件，影响共用目录中的其他会话。已使用的快照会被移除。' : '工作区文件保持当前内容。'}无法自动撤销。</p>
            {files && <div className="space-y-1 break-all text-xs">
              {loading ? <p>正在核对工作区…</p> : <>
                {preview?.cleanFiles?.map(path => <div key={path} className="font-mono">{path}</div>)}
                {preview?.conflicts?.map(c => <div key={c.path} className="text-gn-yellow">{conflicts[c.conflictType] ?? c.conflictType} · {c.path}</div>)}
                {conflict && <label className="block pt-2"><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} /> 我确认覆盖以上外部变更</label>}
              </>}
            </div>}
            <div className="flex justify-end gap-2">
              <button type="button" className={button} onClick={back}>返回</button>
              <button type="button" className={button} onClick={close}>取消</button>
              <button type="button" className={`${button} bg-gn-bg-highlight text-gn-red`} disabled={!canExecute} onClick={() => void execute()}>确认回退</button>
            </div>
          </>}
        </>}
      </div>
    </div>
  </div>
}
