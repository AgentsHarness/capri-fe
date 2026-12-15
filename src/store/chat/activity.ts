import { CAPABILITY_SINCE, type Capability } from '../../api/types/session.generated'
import type { ChatState } from './types'
import { runtime } from './globals'
import { viewRuntime } from './runtimes'

export function activityAccess(s: ChatState) {
  const id = viewRuntime(s)
  const info = s.runtimes?.find(item => item.id === id)
  const ready = !!s.sessionId && !!s.hostId && s.runtimeHost === s.hostId &&
    (!s.selectedHostId || s.selectedHostId === s.hostId) && (!s.runtimes || info?.available === true)
  const caps = info?.capabilities ?? {}
  const standard = (info?.capabilityVersion ?? 0) >= CAPABILITY_SINCE.taskList
  const legacy = !standard && id === 'grok' && caps.grokExtensions !== false
  const enabled = (key: Capability) => ready && (caps[key] ?? legacy)
  const snapshot = (standard || caps.taskList === true || caps.subagentList === true || caps.taskProbe === true) &&
    (!s.guestIdentity || s.guestActivity === true)
  const writable = !s.guestIdentity && !s.historyLoading
  const tasks = enabled('taskList')
  const subagents = enabled('subagentList')
  const probe = enabled('taskProbe')
  return {
    snapshot, tasks, subagents, probe, available: tasks || subagents || probe,
    output: enabled('taskOutput'),
    kill: writable && enabled('taskKill'),
    cancel: writable && enabled('subagentCancel'),
    background: writable && enabled('terminalBackground'),
  }
}

export function activityScope(s: ChatState): string {
  return JSON.stringify([s.selectedHostId, s.hostId, s.runtimeHost, s.workspaceEpoch,
    runtime.sessionSwitchGen, viewRuntime(s), s.sessionId, s.cwd, s.guestIdentity?.guest?.id])
}
