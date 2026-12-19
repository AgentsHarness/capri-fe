import { usePane } from '../../hooks/usePane'
import { useEffect, useRef } from 'react'
import { native, type NativeAction } from '../../api/rpc/native'
import { useNativeRead } from '../../hooks/useNativeRead'
import { turnIsLive } from '../../store/chat/turnStatus'
import { ExistingTask } from './ExistingTasks'
import { CreateSchedule, ScheduleRow, type Schedule } from './DshSchedules'

type Stream = { kind: string; streamId: string; label?: string; active: boolean }
type PanelState = { tools: boolean; items: Stream[] }
const activeOnly = { activeOnly: true }

// Only discover handles that already exist. Once the last one finishes there
// is no launcher in Capri, so we can stop polling this resource entirely.
export function useStreams(read: NativeAction, stop: NativeAction, title: string) {
  const { data, scope, refresh } = useNativeRead<Stream[] | PanelState>(read, read.key.startsWith('dsh.') ? activeOnly : undefined)
  const rows = Array.isArray(data) ? data : data?.items ?? []
  const active = rows.filter(row => row.active && row.streamId)
  const polling = active.length > 0
  useEffect(() => {
    if (!polling) return
    const timer = window.setInterval(refresh, 30000)
    return () => window.clearInterval(timer)
  }, [polling, refresh])
  const tasks = active.map(row => <ExistingTask key={scope + ':' + row.kind + ':' + row.streamId} action={stop}
    title={title + ' · ' + (row.label || row.streamId)} params={{ streamId: row.streamId }} refresh={refresh} />)
  if (data && !Array.isArray(data) && data.tools) tasks.push(<ExistingTask key="access" title="Agent 可读取用户终端"
    label="撤销访问" action={native.terminalTools} params={{ enabled: false }} refresh={refresh} />)
  return tasks
}

function useExistingTasks() {
  const commands = useStreams(native.processes, native.killProcess, '进程')
  const monitors = useStreams(native.monitors, native.stopMonitor, '文件监控')
  const samples = useStreams(native.samples, native.stopSample, '采样')
  const calls = useStreams(native.calls, native.endCall, '实时通话')
  const terminals = useStreams(native.terminals, native.closeTerminal, '终端')
  const userTerminals = useStreams(native.userTerminals, native.closeUserTerminal, '用户终端')
  const grok = useStreams(native.grokTerminals, native.stopTerminal, '终端')
  return [...commands, ...monitors, ...samples, ...calls, ...terminals, ...userTerminals, ...grok]
}

const scoped = { currentOnly: true }

export function useTaskRows() {
  const { useChatStore, useUiStore } = usePane()
  const tasks = useExistingTasks()
  const result = useNativeRead<{ currentOnly?: boolean; items: Schedule[] }>(native.schedules, scoped)
  const { scope, refresh } = result
  const draft = useUiStore(s => s.overlay?.kind === 'schedule' ? s.overlay : undefined)
  const rows = result.data?.currentOnly ? result.data.items.filter(row => row.status !== 'ended') : []
  const active = useChatStore(turnIsLive)
  const wasActive = useRef(active)
  useEffect(() => {
    if (!scope) return
    window.addEventListener('focus', refresh)
    return () => window.removeEventListener('focus', refresh)
  }, [scope, refresh])
  useEffect(() => {
    if (scope && wasActive.current && !active) refresh()
    wasActive.current = active
  }, [scope, active, refresh])
  useEffect(() => {
    if (draft && draft.scope !== scope) useUiStore.getState().closeOverlay('schedule')
  }, [useUiStore, scope, draft])
  if (scope) for (const row of rows) {
    tasks.push(<ScheduleRow key={scope + row.id} scope={scope} task={row} refresh={refresh} />)
  }
  return {
    tasks,
    dialog: scope && draft && draft.scope === scope && <CreateSchedule draft={draft} refresh={refresh}
      error={result.error || (result.data && !result.data.currentOnly ? '请更新 Host 以支持当前会话日程' : undefined)}
      ready={!!result.data?.currentOnly} />,
  }
}
