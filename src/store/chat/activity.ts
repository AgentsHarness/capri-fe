import type { Capability } from '../../api/types/session.generated'
import type { ChatState } from './types'
import { globalsFor } from './globals'
import { currentRuntime, viewRuntime } from './runtimes'

export function activityAccess(s: ChatState) {
  const info = currentRuntime(s)
  const enabled = (key: Capability) => !!s.sessionId && info?.capabilities[key] === true
  const writable = !s.guestIdentity && !s.historyLoading
  const tasks = enabled('taskList')
  const subagents = enabled('subagentList')
  const probe = enabled('taskProbe')
  return {
    tasks, subagents, probe, available: tasks || subagents || probe,
    output: enabled('taskOutput'),
    kill: writable && enabled('taskKill'),
    cancel: writable && enabled('subagentCancel'),
    message: writable && subagents && enabled('subagentMessage'),
    background: writable && enabled('terminalBackground'),
  }
}

export function activityScope(s: ChatState): string {
  const { runtime } = globalsFor(s)
  return JSON.stringify([s.selectedHostId, s.hostId, s.runtimeHost, s.workspaceEpoch,
    runtime.sessionSwitchGen, viewRuntime(s), s.sessionId, s.cwd, s.guestIdentity?.guest?.id])
}
