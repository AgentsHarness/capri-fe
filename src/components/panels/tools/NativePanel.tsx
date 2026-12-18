import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Search, X } from 'lucide-react'
import { dshSessions } from '../../../api/rpc/native/dsh'
import { actionBody, initialDraft, relevantFields, type ActionDraft, type Field, type NativeAction } from '../../../api/rpc/native/forms'
import { fieldSuggestions, sessionChoices, type FieldSuggestions } from '../../../lib/nativeFields'
import { fileReadResult } from '../../../lib/nativeMedia'
import { useChatStore } from '../../../store/chat'
import { extensionScope } from '../../../store/chat/extensions'
import { availableActions, hasActions, nativeAllowed, nativeBusy, openNative, runNative } from '../../../store/chat/native'
import { hasPendingInteraction } from '../../../store/chat/pending'
import { currentRuntime } from '../../../store/chat/runtimes'
import { useUiStore } from '../../../store/ui'
import { ConfirmDialog } from '../../ui/ConfirmButton'
import { Spinner } from '../../ui/Spinner'
import { RecordingInput } from './NativeMedia'
import { OperationResult } from './NativeStream'

const inputClass = 'mt-1 min-h-9 w-full min-w-0 rounded-md border border-gn-prompt-border bg-gn-bg-base px-2 py-1.5 text-[12px] text-gn-fg outline-none focus:border-gn-cyan'
const formatHints = { lines: '每行一项', object: 'JSON 对象', array: 'JSON 数组', json: 'JSON', multiline: '' }

function SessionPicker({ scope, mode, value, update }: {
  scope: string; mode: NonNullable<Field['sessionChoices']>; value: string | boolean; update: (value: string) => void
}) {
  const allowed = useChatStore(s => nativeAllowed(s, dshSessions))
  const [offset, setOffset] = useState<number>()
  const [page, setPage] = useState<ReturnType<typeof sessionChoices>>()
  const [error, setError] = useState('')
  const limit = 12
  useEffect(() => {
    if (offset == null || !allowed) return
    const controller = new AbortController()
    const { signal } = controller
    setError('')
    setPage(undefined)
    runNative(scope, dshSessions, { scope: mode, offset: String(offset), limit: String(limit) }, signal).then(data => {
      if (!signal.aborted) setPage(sessionChoices(data, offset))
    }).catch(err => {
      if (!signal.aborted) setError(err instanceof Error ? err.message : String(err))
    })
    return () => controller.abort()
  }, [allowed, mode, offset, scope])
  if (!allowed) return null
  const selected = page?.items.find(item => item.id === value)
  return <div className="mt-1">
    <button type="button" className="min-h-7 text-gn-cyan" aria-expanded={offset != null}
      onClick={() => setOffset(offset == null ? 0 : undefined)}>{offset == null ? '从会话列表选择' : '收起会话列表'}</button>
    {offset == null && selected && <p className="truncate text-gn-muted">{selected.title || selected.cwd}</p>}
    {offset != null && <div className="rounded-md border border-gn-prompt-border p-1">
      {error ? <p role="alert" className="p-2 text-gn-red">{error}</p> : !page ? <Spinner size={14} /> : <>
        <div className="max-h-48 overflow-auto overscroll-contain">
          {page.items.length === 0 && <p className="p-2 text-gn-muted">暂无可选会话</p>}
          {page.items.map(row => <button key={row.id} type="button" aria-pressed={row.id === value}
            className="block w-full rounded p-2 text-left hover:bg-gn-bg-highlight aria-pressed:bg-gn-bg-highlight"
            onClick={() => { update(row.id); setOffset(undefined) }}>
            <span className="block truncate">{row.title || row.id}</span>
            <span className="block truncate text-[11px] text-gn-muted" title={row.id}>{row.title && row.id.slice(0, 8) + ' · '}{row.cwd}</span>
          </button>)}
        </div>
        {(offset > 0 || page.total > limit) && <div className="flex justify-between gap-2 px-2 py-1 text-gn-cyan">
          <button type="button" disabled={offset === 0} onClick={() => setOffset(offset - limit)}>上一页</button>
          <button type="button" disabled={offset + limit >= page.total} onClick={() => setOffset(offset + limit)}>下一页</button>
        </div>}
      </>}
    </div>}
  </div>
}

function ActionInput({ spec, value, update, suggestions, scope }: {
  spec: Field; value: string | boolean; update: (value: string | boolean) => void; suggestions?: string[]; scope: string
}) {
  const listId = useId()
  if (spec.format === 'recording') return <RecordingInput value={String(value ?? '')} update={update} />
  if (spec.format === 'boolean' && !spec.choices) return (
    <label className="flex min-h-8 items-center gap-2 text-gn-fg2">
      <input type="checkbox" checked={value === true} onChange={e => update(e.target.checked)} />{spec.label}
    </label>
  )
  const multiline = spec.format && Object.hasOwn(formatHints, spec.format)
  const hint = multiline ? formatHints[spec.format as keyof typeof formatHints] : ''
  const numeric = spec.format === 'integer' || spec.format === 'number'
  const choices = suggestions?.length && spec.format !== 'password' ? suggestions : undefined
  const props = { autoComplete: 'off', className: inputClass, placeholder: spec.hint || hint, required: !spec.optional, value: String(value ?? '') }
  const input = (
    <label className={multiline ? 'col-span-full' : 'min-w-0'}>
      <span className="text-gn-fg2">{spec.label}</span>
      {spec.optional && <span className="ml-1 text-[10px] text-gn-muted">选填</span>}
      {spec.choices ? (
        <select {...props} onChange={e => update(e.target.value)}>
          {spec.optional && <option value="">默认</option>}
          {spec.choices.map(v => <option key={v} value={v}>{spec.choiceLabels?.[v] ?? v}</option>)}
        </select>
      ) : multiline ? (
        <textarea {...props} spellCheck={false} rows={spec.format === 'lines' ? 2 : 4}
          className={inputClass + ' resize-y font-mono'} onChange={e => update(e.target.value)} />
      ) : (
        <>
          <input {...props} type={numeric ? 'number' : spec.format === 'password' ? 'password' : 'text'}
            list={choices && listId} min={spec.min} max={spec.max} step={spec.format === 'integer' ? 1 : 'any'} onChange={e => update(e.target.value)} />
          {choices && <datalist id={listId}>{choices.map(v => <option key={v} value={v} />)}</datalist>}
        </>
      )}
    </label>
  )
  if (!spec.sessionChoices) return input
  return <div className="min-w-0">{input}<SessionPicker scope={scope} mode={spec.sessionChoices} value={value} update={update} /></div>
}

function reveal(element: HTMLElement | null) {
  element?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' })
}

function ActionForm({ item, scope, running, setRunning, prefill, suggestions, onResult }: {
  item: NativeAction; scope: string; running: boolean; setRunning: (value: boolean) => void
  prefill?: ActionDraft; suggestions?: FieldSuggestions; onResult: (value: unknown) => void
}) {
  const target = useChatStore.getState()
  const [draft, setDraft] = useState(() => ({ ...initialDraft(item, { sessionId: target.sessionId!, cwd: target.cwd }), ...prefill }))
  const form = useRef<HTMLFormElement>(null)
  useLayoutEffect(() => {
    const pane = form.current?.parentElement
    if (pane) pane.scrollTop = 0
  }, [])
  const readRequest = useRef<AbortController | null>(null)
  useEffect(() => () => readRequest.current?.abort(), [])
  const [result, setResult] = useState<{ value: unknown }>()
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState(false)
  const busy = useChatStore(s => nativeBusy(s, item))
  const responding = useChatStore(hasPendingInteraction)
  const run = async () => {
    if (running || busy) return
    setRunning(true)
    setConfirm(false)
    setError('')
    setResult(undefined)
    try {
      readRequest.current = item.write ? null : new AbortController()
      const value = await runNative(scope, item, draft, readRequest.current?.signal)
      onResult(value)
      setResult({ value: fileReadResult(item, draft, value) })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setRunning(false)
    }
  }
  const submit = () => {
    if (busy || running) return
    if (item.confirm) {
      try {
        actionBody(item, draft, { sessionId: target.sessionId!, cwd: target.cwd }, currentRuntime(target)!.id)
        setConfirm(true)
      } catch (err) { setError(err instanceof Error ? err.message : String(err)) }
    } else void run()
  }
  return (
    <>
    <form ref={form} onSubmit={e => { e.preventDefault(); submit() }}>
      {item.description && <p className="mb-3 text-gn-muted">{item.description}</p>}
      <fieldset disabled={running} className="grid min-w-0 gap-x-3 gap-y-2 sm:grid-cols-2">
        {relevantFields(item, draft).map(spec => responding && spec.format === 'recording' ? null : <ActionInput scope={scope} spec={spec} key={spec.name} value={draft[spec.name]} suggestions={suggestions?.get(spec.name)}
          update={value => setDraft(prev => ({ ...prev, [spec.name]: value }))} />)}
      </fieldset>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button type="submit" className="gn-primary flex min-h-8 items-center gap-2 rounded-full bg-gn-fg px-4 text-gn-bg-base disabled:opacity-50" disabled={running || busy}>
          {running && <Spinner size={12} />}{running ? '执行中…' : item.title}
        </button>
        {busy && <span className="text-gn-muted">请等待当前回合结束</span>}
      </div>
      {confirm && !responding && <ConfirmDialog action={item.title} message={item.confirm!} disabled={busy || running}
        onCancel={() => setConfirm(false)} onConfirm={() => void run()} />}
      {error && <p ref={reveal} role="alert" className="mt-3 whitespace-pre-wrap break-all text-gn-red">{error}</p>}
    </form>
    {result && <div ref={reveal}><OperationResult value={result.value} item={item} scope={scope} /></div>}
    </>
  )
}

export function NativeShortcut({ section, onOpen }: { section: string; onOpen?: () => void }) {
  const available = useChatStore(s => hasActions(s, section))
  return available ? <button type="button" className="ml-2 text-[11px] text-gn-cyan"
    onClick={() => { onOpen?.(); openNative(section) }}>管理{section}</button> : null
}

export function NativePanel({ scope, section, prefill }: {
  scope: string; section?: string; prefill?: { action: string; draft: ActionDraft }
}) {
  const close = useUiStore(s => s.closeOverlay)
  const current = useChatStore(extensionScope)
  const runtime = useChatStore(currentRuntime)
  const workspace = useChatStore(s => s.workspace)
  const available = useChatStore(s => hasActions(s))
  const responding = useChatStore(hasPendingInteraction)
  const [running, setRunning] = useState(false)
  const [query, setQuery] = useState('')
  const [group, setGroup] = useState(section)
  const [selected, setSelected] = useState<NativeAction | undefined>(() => prefill && availableActions(useChatStore.getState())
    .find(group => group.name === section)?.actions.find(action => action.action === prefill.action))
  const [suggestions, setSuggestions] = useState<{ group: string; fields: FieldSuggestions }>()
  useEffect(() => {
    if (current !== scope || !available) close('native')
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.isComposing || hasPendingInteraction(useChatStore.getState()) || document.querySelector('dialog[open]')) return
      e.stopPropagation()
      close('native')
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [close, current, scope, available])
  if (current !== scope || !available || !runtime) return null
  const state = useChatStore.getState()
  const keyword = query.trim().toLowerCase()
  const sections = availableActions({ ...state, workspace }).map(s => ({ ...s, actions: s.actions.filter(item =>
    [s.name, item.title, item.action, item.path].some(part => part?.toLowerCase().includes(keyword))) }))
    .filter(s => s.actions.length > 0)
  const active = sections.find(s => s.name === group) ?? sections[0]
  const item = selected && active?.actions.includes(selected) ? selected : active?.actions[0]
  return createPortal(
    <div className="gn-modal-dim fixed inset-0 z-50 flex items-start justify-center p-3 sm:p-6" style={responding ? { display: 'none' } : undefined}
      onMouseDown={e => { if (e.target === e.currentTarget) close('native') }}>
      <div role="dialog" aria-modal="true" aria-label="Agent 操作" className="gn-modal-panel mt-[4dvh] flex max-h-[85dvh] min-h-[min(348px,85dvh)] w-full max-w-[740px] flex-col overflow-hidden text-[12px] text-gn-fg sm:min-h-[min(440px,85dvh)]">
        <header className="gn-modal-header">
          <strong className="shrink-0 text-[13px]">{runtime.name} 操作</strong>
          <span className="min-w-0 truncate text-gn-muted" title={state.cwd}>{state.cwd}</span>
          <button type="button" aria-label="关闭" className="ml-auto shrink-0 rounded p-1 text-gn-muted hover:bg-gn-bg-highlight" onClick={() => close('native')}><X size={14} /></button>
        </header>
        <div className="flex min-h-0 flex-auto flex-col sm:flex-row">
          <nav aria-label="操作分类" className="shrink-0 border-b border-gn-prompt-border/60 p-2 sm:w-44 sm:overflow-y-auto sm:border-b-0 sm:border-r">
            <label className="mb-1 flex items-center gap-2 rounded-md bg-gn-bg-dark px-2 text-gn-muted">
              <Search size={13} aria-hidden />
              <input aria-label="查找操作" disabled={running} className="min-h-8 min-w-0 flex-1 bg-transparent outline-none" placeholder="查找操作" value={query} onChange={e => setQuery(e.target.value)} />
            </label>
            <div className="flex gap-1 overflow-x-auto sm:flex-col">
              {sections.map(s => <button type="button" key={s.name} ref={s === active ? reveal : undefined} aria-pressed={s === active} disabled={running}
                className="shrink-0 rounded-md px-2.5 py-2 text-left text-gn-muted hover:text-gn-fg aria-pressed:bg-gn-bg-highlight aria-pressed:text-gn-fg"
                onClick={() => { setGroup(s.name); setSelected(undefined) }}>{s.name}</button>)}
            </div>
          </nav>
          <div className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain p-4">
            {item ? <>
              <select aria-label="选择操作" disabled={running} className={inputClass + ' mb-3 font-medium'}
                value={active.actions.indexOf(item)} onChange={e => setSelected(active.actions[Number(e.target.value)])}>
                {active.actions.map((entry, index) => <option key={entry.title} value={index}>{entry.title}</option>)}
              </select>
              <ActionForm key={active.name + '/' + item.title} scope={scope} item={item} running={running} setRunning={setRunning}
                prefill={active.name === section && prefill?.action === item.action ? prefill?.draft : undefined}
                suggestions={suggestions?.group === active.name ? suggestions.fields : undefined}
                onResult={value => setSuggestions({ group: active.name, fields: fieldSuggestions(value) })} />
            </> : <p className="text-gn-muted">没有匹配的操作</p>}
          </div>
        </div>
      </div>
    </div>, document.body,
  )
}
