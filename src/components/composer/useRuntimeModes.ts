import { useEffect, useState } from 'react'
import type { ModePatch, RuntimeModes } from '../../api/types/session.payloads.generated'
import { useChatStore } from '../../store/chat'
import { changeRuntimeMode, modeAccess, readRuntimeModes } from '../../store/chat/runtimeModes'
import { markSessionInUse, workspaceScope } from '../../store/chat/workspace'
import { viewRuntime } from '../../store/chat/runtimes'
import { turnIsLive } from '../../store/chat/turnStatus'
import { pushToast } from '../../store/toast'

export function useRuntimeModes(open: boolean) {
  const runtimeId = useChatStore(viewRuntime)
  const deferred = !open && (runtimeId === 'codex' || runtimeId === 'dsh')
  const scope = useChatStore(workspaceScope)
  const enabled = useChatStore(s => modeAccess(s).enabled)
  const read = useChatStore(s => modeAccess(s).read && !s.modeWriting)
  const reason = useChatStore(s => modeAccess(s).reason)
  const restored = useChatStore(s => s.runtimeModeSnapshot?.scope === scope ? s.runtimeModeSnapshot : undefined)
  const pending = useChatStore(s => !s.sessionId && s.pendingMode?.scope === scope ? s.pendingMode.patch : undefined)
  const revision = useChatStore(s => s.runtimeModeRevision)
  const live = useChatStore(turnIsLive)
  const [retry, setRetry] = useState(0)
  const [snapshot, setSnapshot] = useState<{ scope: string; revision?: number; state?: RuntimeModes; error?: string }>()
  useEffect(() => {
    if (!read || deferred) return
    let active = true
    const current = () => active && workspaceScope(useChatStore.getState()) === scope
    void readRuntimeModes(useChatStore.getState()).then(state => {
      if (current()) setSnapshot({ scope, revision, state })
    }, (error: unknown) => {
      if (!current() || markSessionInUse(useChatStore.getState(), useChatStore.setState, error)) return
      setSnapshot({ scope, revision, error: error instanceof Error ? error.message : '读取权限失败' })
    })
    return () => { active = false }
  }, [scope, read, deferred, live, revision, retry])

  const current = snapshot?.scope === scope && snapshot.revision === revision ? snapshot : undefined
  const state = current?.state && { ...current.state, ...pending }
  const apply = async (patch: ModePatch) => {
    try {
      const result = await changeRuntimeMode(useChatStore.getState, useChatStore.setState, scope, patch)
      if (result) setSnapshot({ scope, revision, state: result })
    } catch (error) {
      const s = useChatStore.getState()
      if (workspaceScope(s) !== scope || markSessionInUse(s, useChatStore.setState, error)) return
      pushToast(error instanceof Error ? error.message : '切换权限失败')
    }
  }
  return {
    runtimeId, enabled, deferred, reason, state, selection: state ?? restored, apply, error: current?.error,
    retry: () => { setSnapshot(undefined); setRetry(n => n + 1) },
  }
}
