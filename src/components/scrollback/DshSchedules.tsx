import { usePane } from '../../hooks/usePane'
import { useState } from 'react'
import { native } from '../../api/rpc/native'
import { usePendingAction } from '../../hooks/usePendingAction'
import { nativeFor, nativeAllowed } from '../../store/chat/native'
import { ConfirmButton, ConfirmDialog } from '../ui/ConfirmButton'

export type Schedule = {
  id: string; title: string; prompt: string; status: 'active' | 'paused' | 'ended'
  everySeconds?: number; scheduledAt: string; updatedAt?: string
}
const field = 'mt-1 w-full rounded-md border border-gn-prompt-border bg-gn-bg-dark px-2 py-1.5 text-base text-gn-fg sm:text-sm'

function interval(seconds: number) {
  if (seconds % 86400 === 0) return seconds / 86400 + ' 天'
  if (seconds % 3600 === 0) return seconds / 3600 + ' 小时'
  if (seconds % 60 === 0) return seconds / 60 + ' 分钟'
  return seconds + ' 秒'
}

export function CreateSchedule({ draft, ready, error, refresh }: {
  draft: { seconds: number; prompt: string; scope: string }; ready: boolean; error?: string; refresh: () => void
}) {
  const { paneScope, useChatStore, useUiStore } = usePane()
  const { runNative } = nativeFor(paneScope)
  const { busy, run } = usePendingAction()
  const unit = draft.seconds % 60 === 0 ? 60 : 1
  const [seconds, setSeconds] = useState(draft.seconds)
  const [text, setText] = useState(draft.prompt)
  const [failure, setFailure] = useState('')
  const target = useChatStore(s => s.sessionTitle || s.sessions.find(row => row.sessionId === s.sessionId)?.title || s.cwd)
  const prompt = text.trim()
  const valid = Number.isSafeInteger(seconds) && seconds >= 60 && Number.isFinite(new Date(Date.now() + seconds * 1000).getTime())
  const close = () => useUiStore.getState().closeOverlay('schedule')
  function create() {
    void run('create', async () => {
      setFailure('')
      try {
        const title = Array.from(prompt).slice(0, 40).join('')
        await runNative(draft.scope, native.newSchedule, { kind: 'every', seconds, target: 'current', prompt, title })
        refresh()
        const ui = useUiStore.getState()
        ui.setTasksBarOpen(true)
        if (ui.overlay === draft) close()
      } catch (error) { setFailure(String(error)) }
    })
  }
  return <ConfirmDialog action="创建日程" destructive={false} message={'当前会话 · ' + target} onCancel={close}
    disabled={!ready || busy || !valid || !prompt} onConfirm={create}>
    <label className="mt-3 block text-xs">执行间隔（{unit === 60 ? '分钟' : '秒'}）
      <input className={field} type="number" inputMode="numeric" min={60 / unit} value={seconds / unit || ''} onChange={e => setSeconds(Number(e.target.value) * unit)} />
    </label>
    <p className="mt-1 text-xs text-gn-muted">{valid ? '每 ' + interval(seconds) + ' 执行一次，首次约在 ' + new Date(Date.now() + seconds * 1000).toLocaleString() : '请输入至少 60 秒的整数间隔'}</p>
    <label className="mt-3 block text-xs">任务内容
      <textarea className={field} rows={3} value={text} onChange={e => setText(e.target.value)} />
    </label>
    {(error || failure) && <div role="alert" className="text-xs text-gn-red">{error || failure} {error && <button onClick={refresh}>重试</button>}</div>}
  </ConfirmDialog>
}

export function ScheduleRow({ task, scope, refresh }: { task: Schedule; scope: string; refresh: () => void }) {
  const { paneScope, pushToast, useChatStore } = usePane()
  const { runNative } = nativeFor(paneScope)
  const { busy, run } = usePendingAction()
  const manage = useChatStore(s => nativeAllowed(s, native.updateSchedule))
  const active = task.status === 'active'
  function change(remove: boolean) {
    void run(task.id, async () => {
      const params = { id: task.id, expectedUpdatedAt: task.updatedAt ?? null, currentOnly: true }
      try {
        if (remove) await runNative(scope, native.deleteSchedule, params)
        else await runNative(scope, native.updateSchedule, { ...params, active: !active })
      } catch (error) { pushToast(String(error), { type: 'error' }) }
      refresh()
    })
  }
  return <div className="flex shrink-0 items-start gap-2 text-xs text-gn-fg">
    <details className="min-w-0 flex-1">
      <summary className="cursor-pointer truncate py-2">
        <span className="text-gn-muted">{!active ? '已暂停' : task.everySeconds ? '每 ' + interval(task.everySeconds) : '日程'} · </span>{task.title}
      </summary>
      {task.prompt !== task.title && <p className="select-text whitespace-pre-wrap break-words pb-1">{task.prompt}</p>}
      <p className="pb-2 text-gn-muted">{active ? '下次执行 · ' + new Date(task.scheduledAt).toLocaleString() : task.everySeconds ? '每 ' + interval(task.everySeconds) : '日程已暂停'}</p>
    </details>
    {manage && <>
      <button disabled={busy} className="py-2 text-gn-cyan" onClick={() => change(false)}>{active ? '暂停' : '恢复'}</button>
      <ConfirmButton className="py-2 text-gn-red" action="删除日程" disabled={busy}
        message={'确定删除「' + task.title + '」及其投递记录？'} onConfirm={() => change(true)}>删除</ConfirmButton>
    </>}
  </div>
}
