import { usePane } from '../../../hooks/usePane'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Check, RefreshCw, TriangleAlert, Users, X } from 'lucide-react'
import { newIdempotencyKey } from '../../../api/idempotency'
import type { DSHTeamChange, DSHTeamState, DSHTeamTask } from '../../../api/types/session.payloads.generated'
import { usePendingAction } from '../../../hooks/usePendingAction'
import { commandAccess } from '../../../store/chat/commandAccess'
import { currentFeature, feature } from '../../../store/chat/extensions'
import { Spinner } from '../../ui/Spinner'

const button = 'inline-flex min-h-9 shrink-0 items-center justify-center gap-1 rounded px-2 py-1 text-[12px] text-gn-fg2 hover:bg-gn-bg-highlight hover:text-gn-fg disabled:cursor-not-allowed disabled:opacity-50 sm:min-h-7 sm:text-[11px]'
const field = 'min-w-0 rounded border border-gn-prompt-border bg-gn-bg-dark px-2 py-1.5 text-base text-gn-fg placeholder:text-gn-muted focus:border-gn-prompt-border-active focus:outline-none sm:text-[12px]'

type Update = (change: DSHTeamChange, onSuccess?: () => void) => void
type Editor = { task: DSHTeamTask; action: 'edit' | 'set_dependencies' }

export function TeamPanel({ scope }: { scope: string }) {
  const { surface, useChatStore, useUiStore } = usePane()
  const get = useChatStore.getState
  const close = useCallback(() => useUiStore.getState().closeOverlay('dsh-team'), [useUiStore])
  const panel = useRef<HTMLDivElement>(null)
  const [board, setBoard] = useState<DSHTeamState>()
  const [error, setError] = useState<{ message: string; stale?: boolean }>()
  const retry = useRef<{ body: string; key: string } | undefined>(undefined)
  const { busy, run } = usePendingAction()
  const manage = useChatStore(s => !!feature(s, 'manageTeam'))
  const idle = useChatStore(s => commandAccess(s).idle)
  const disabled = busy || !idle || !!error?.stale

  const read = useCallback(async () => {
    const authorized = currentFeature(get, 'team', scope)
    const source = authorized()
    const { sessionId, cwd } = get()
    if (!source || !sessionId) return
    try {
      const next = await source.read({ sessionId, cwd })
      if (authorized()) setBoard(next)
    } catch (e) {
      if (!authorized()) return
      // Keep local drafts available across a failed refresh, but block stale writes.
      setError({ message: e instanceof Error ? e.message : String(e), stale: true })
    }
  }, [get, scope])

  const refresh = useCallback(() => {
    void run('refresh', async () => {
      setError(undefined)
      await read()
    })
  }, [read, run])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!surface.ownsKeys(e)) return
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      close()
    }
    window.addEventListener('keydown', onKey, true)
    panel.current?.focus()
    refresh()
    return () => window.removeEventListener('keydown', onKey, true)
  }, [close, surface, refresh])

  const update: Update = (change, onSuccess) => {
    if (disabled) return
    void run(change.action, async () => {
      const authorized = currentFeature(get, 'manageTeam', scope)
      const writer = authorized()
      const state = get()
      if (!writer || !state.sessionId || !commandAccess(state).idle) return
      const target = { sessionId: state.sessionId, cwd: state.cwd }
      // Reuse the key for an unchanged retry after a lost response, especially for task creation.
      const body = JSON.stringify(change)
      const key = retry.current?.body === body ? retry.current.key : newIdempotencyKey()
      retry.current = { body, key }
      setError(undefined)
      try {
        const next = await writer.update(target, change, key)
        if (!authorized()) return
        retry.current = undefined
        setBoard(next)
        onSuccess?.()
      } catch (e) {
        if (!authorized()) return
        setError({ message: e instanceof Error ? e.message : String(e) })
        // Reconcile a revision conflict or uncertain delivery before offering another edit.
        await read()
      }
    })
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center gn-modal-dim p-3 sm:p-4"
      role="dialog"
      aria-label="团队任务"
      aria-modal="true"
      onMouseDown={e => { if (e.target === e.currentTarget) close() }}
    >
      <div ref={panel} tabIndex={-1} className="gn-modal-panel mt-8 flex max-h-[80cqh] w-full max-w-[560px] flex-col">
        <header className="gn-modal-header">
          <Users size={15} className="text-gn-cyan" aria-hidden />
          <span className="text-[13px] font-bold text-gn-fg">团队任务</span>
          <button type="button" className={button} disabled={busy} onClick={refresh}>
            {busy ? <Spinner size={12} /> : <RefreshCw size={12} aria-hidden />}
            刷新
          </button>
          <button type="button" className={`${button} ml-auto`} onClick={close} aria-label="关闭" title="关闭 (Esc)">
            <X size={15} aria-hidden />
          </button>
        </header>
        {error && <div role="alert" className="max-h-24 shrink-0 overflow-y-auto break-words px-4 py-2 text-[12px] text-gn-red">{error.message}</div>}
        <div className="min-h-0 overflow-y-auto overscroll-contain text-[12px] text-gn-fg">
          {board && (
            <>
              <div className="flex flex-wrap items-center gap-2 border-b border-gn-prompt-border/50 px-4 py-2">
                <span className={board.enabled ? 'text-gn-green' : 'text-gn-muted'}>
                  {board.enabled ? '团队已开启' : '团队已关闭'}
                </span>
                {!manage ? <span className="text-gn-muted">只读</span> : (
                  <>
                    {!idle && <span className="text-gn-muted">当前回合结束后可编辑</span>}
                    <button
                      type="button"
                      className={`${button} ml-auto border border-gn-prompt-border`}
                      disabled={disabled}
                      onClick={() => update({ action: board.enabled ? 'disable' : 'enable' })}
                    >
                      {board.enabled ? '关闭团队' : '开启团队'}
                    </button>
                  </>
                )}
              </div>
              {manage && board.enabled && (
                <div className="border-b border-gn-prompt-border/50 px-4 py-3">
                  <TaskForm tasks={board.tasks} disabled={disabled} update={update} />
                </div>
              )}
              {board.enabled && !board.tasks.length && <p className="py-6 text-center text-gn-muted">暂无团队任务</p>}
              {board.tasks.map(task => (
                <TeamTask key={task.id} task={task} tasks={board.tasks} disabled={disabled}
                  update={manage && board.enabled && task.status !== 'deleted' ? update : undefined} />
              ))}
            </>
          )}
        </div>
      </div>
    </div>
  )
}

function TeamTask({ task, tasks, disabled, update }: {
  task: DSHTeamTask
  tasks: DSHTeamTask[]
  disabled: boolean
  update?: Update
}) {
  const [editor, setEditor] = useState<Editor>()
  const completed = task.status === 'completed'
  const claimed = task.status === 'in_progress'
  const pending = task.status === 'pending'
  const action = (name: string, label: string, unavailable = false) => (
    <button
      type="button"
      className={button}
      disabled={disabled || unavailable}
      onClick={() => update?.({ action: name, taskId: task.id, expectedRevision: task.revision })}
    >
      {label}
    </button>
  )
  return (
    <article className="border-b border-gn-prompt-border/50 px-4 py-2.5 last:border-0" aria-label={task.subject}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-gn-muted">
        <span className="break-all font-mono">#{task.id}</span>
        {completed && <span className="inline-flex items-center gap-1 text-gn-green"><Check size={12} aria-hidden />已完成</span>}
        {claimed && <span className="text-gn-cyan">进行中</span>}
        {pending && <span>{task.ready ? '待认领' : '等待中'}</span>}
        {!completed && !claimed && !pending && <span>{task.status}</span>}
        {task.ownerName && <span className="break-all">{task.ownerName}</span>}
        {update && !editor && (
          <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-1">
            <button type="button" className={button} disabled={disabled} onClick={() => setEditor({ task, action: 'edit' })}>编辑</button>
            <button type="button" className={button} disabled={disabled} onClick={() => setEditor({ task, action: 'set_dependencies' })}>设置依赖</button>
            {pending && action('claim', '认领', !task.ready)}
            {claimed && action('release', '释放')}
            {claimed && action('complete', '完成')}
            {completed && action('reopen', '重新打开')}
          </div>
        )}
      </div>
      <h3 className="mt-0.5 break-words font-medium">{task.subject}</h3>
      {task.description && task.description !== task.subject && (
        <p className="mt-1 whitespace-pre-wrap break-words text-[11.5px] text-gn-fg2">{task.description}</p>
      )}
      {task.blockedBy.length > 0 && (
        <p className="mt-1 break-all text-[11px] text-gn-muted">依赖任务 {task.blockedBy.map(id => '#' + id).join('、')}</p>
      )}
      {!!task.writeScopes?.length && (
        <p className="mt-1 break-all text-[11px] text-gn-muted">写入范围 <span className="font-mono">{task.writeScopes.join('、')}</span></p>
      )}
      {!!task.writeScopeWarnings?.length && (
        <div role="note" aria-label="写入冲突提醒" className="mt-1.5 flex items-start gap-1.5 text-[11.5px] text-gn-orange">
          <TriangleAlert size={13} className="mt-0.5 shrink-0" aria-hidden />
          <ul className="min-w-0 whitespace-pre-wrap break-words">
            {task.writeScopeWarnings.map((warning, i) => <li key={i}>{warning}</li>)}
          </ul>
        </div>
      )}
      {update && editor && (
        <div className="mt-2">
          <TaskForm tasks={tasks} editor={editor} disabled={disabled} update={update} onCancel={() => setEditor(undefined)} />
        </div>
      )}
    </article>
  )
}

function TaskForm({ tasks, editor, disabled, update, onCancel }: {
  tasks: DSHTeamTask[]
  editor?: Editor
  disabled: boolean
  update: Update
  onCancel?: () => void
}) {
  // Keep the draft bound to the revision the user actually opened, even after a refresh.
  const task = editor?.task
  const stale = !!task && tasks.find(row => row.id === task.id)?.revision !== task.revision
  const dependenciesOnly = editor?.action === 'set_dependencies'
  const [subject, setSubject] = useState(task?.subject ?? '')
  const [description, setDescription] = useState(task?.description === task?.subject ? '' : task?.description ?? '')
  const [scopes, setScopes] = useState(task?.writeScopes?.join('\n') ?? '')
  const [blockedBy, setBlockedBy] = useState(task?.blockedBy ?? [])
  const form = useRef<HTMLFormElement>(null)
  useEffect(() => {
    if (editor) form.current?.scrollIntoView?.({ block: 'nearest' })
  }, [editor])

  const sameDependencies = task && blockedBy.length === task.blockedBy.length && blockedBy.every(id => task.blockedBy.includes(id))
  const title = subject.trim()
  const locked = disabled || stale
  const canSave = !locked && (dependenciesOnly ? !sameDependencies : !!title)

  const save = () => {
    if (!canSave) return
    if (dependenciesOnly && task) {
      update({ action: 'set_dependencies', taskId: task.id, expectedRevision: task.revision, blockedBy }, onCancel)
      return
    }
    const writeScopes = [...new Set(scopes.split('\n').map(line => line.trim()).filter(Boolean))]
    if (task) {
      update({
        action: 'edit', taskId: task.id, expectedRevision: task.revision,
        subject: title, description: description.trim() || title, writeScopes,
      }, onCancel)
      return
    }
    update({
      action: 'create', subject: title, description: description.trim(),
      ...(writeScopes.length ? { writeScopes } : {}),
      ...(blockedBy.length ? { blockedBy } : {}),
    }, () => {
      setSubject('')
      setDescription('')
      setScopes('')
      setBlockedBy([])
    })
  }

  const scopeField = (
    <label className="flex flex-col gap-1 text-[11.5px] text-gn-fg2">
      写入范围
      <textarea className={`${field} resize-y font-mono`} rows={2} placeholder="每行一个路径（可选）" disabled={disabled} readOnly={stale}
        value={scopes} onChange={e => setScopes(e.target.value)} />
    </label>
  )
  const dependencies = (
    <DependencyPicker tasks={tasks} taskId={task?.id} value={blockedBy} onChange={setBlockedBy} disabled={locked} />
  )
  return (
    <form
      ref={form}
      aria-label={dependenciesOnly ? '设置依赖' : task ? '编辑任务' : '创建任务'}
      className="flex min-w-0 flex-col gap-2"
      onSubmit={event => {
        event.preventDefault()
        save()
      }}
    >
      {!dependenciesOnly && (
        <>
          <div className="flex items-stretch gap-2">
            <input className={`${field} flex-1`} aria-label="任务标题" placeholder="任务标题" required disabled={disabled} readOnly={stale}
              value={subject} onChange={e => setSubject(e.target.value)} />
            {!task && (
              <button type="submit" className={`${button} border border-gn-prompt-border text-gn-cyan`} disabled={!canSave}>
                创建任务
              </button>
            )}
          </div>
          <textarea className={`${field} resize-y`} aria-label="任务描述" placeholder="任务描述（留空使用标题）" rows={2}
            disabled={disabled} readOnly={stale} value={description} onChange={e => setDescription(e.target.value)} />
        </>
      )}
      {!task ? (
        <details>
          <summary className="cursor-pointer py-1.5 text-[11.5px] text-gn-fg2 hover:text-gn-fg">
            写入范围与依赖{scopes.trim() || blockedBy.length ? '（已填写）' : ''}
          </summary>
          <div className="flex flex-col gap-2 py-1">{scopeField}{dependencies}</div>
        </details>
      ) : (
        <>
          {dependenciesOnly ? dependencies : scopeField}
          {stale && <p role="status" className="text-gn-orange">任务已更新，请核对最新内容后取消并重新编辑。</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className={button} onClick={onCancel}>取消</button>
            <button type="submit" className={`${button} border border-gn-prompt-border text-gn-cyan`} disabled={!canSave}>
              {dependenciesOnly ? '保存依赖' : '保存修改'}
            </button>
          </div>
        </>
      )}
    </form>
  )
}

function DependencyPicker({ tasks, taskId, value, onChange, disabled }: {
  tasks: DSHTeamTask[]
  taskId?: string
  value: string[]
  onChange: (ids: string[]) => void
  disabled: boolean
}) {
  const choices = tasks.filter(row => row.id !== taskId && row.status !== 'deleted')
  const names = new Map(choices.map(row => [row.id, row.subject]))
  // Keep missing dependencies visible so the user can remove them explicitly.
  for (const id of value) {
    if (!names.has(id)) names.set(id, '任务不可用')
  }
  return (
    <fieldset className="min-w-0" disabled={disabled}>
      <legend className="text-[11.5px] text-gn-fg2">依赖任务</legend>
      {!names.size && <p className="py-1 text-gn-muted">暂无其他任务</p>}
      <div className="max-h-44 overflow-y-auto">
        {[...names].map(([id, name]) => (
          <label key={id} className="flex min-h-10 cursor-pointer items-center gap-2 rounded px-1 py-1 hover:bg-gn-bg-highlight sm:min-h-8">
            <input type="checkbox" className="size-4 shrink-0 accent-gn-cyan" checked={value.includes(id)}
              onChange={e => onChange(e.target.checked ? [...value, id] : value.filter(other => other !== id))} />
            <span className="min-w-0 break-words"><span className="break-all font-mono text-gn-muted">#{id}</span> {name}</span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}
