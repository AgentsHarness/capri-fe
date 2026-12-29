import { usePane } from '../../hooks/usePane'
import { useEffect, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { ModePatch, RuntimeModes } from '../../api/types/session.payloads.generated'
import { useAgentDefaults } from '../../store/agentDefaults'
import { agentModeAccess, canChooseAgentPreset, canSwitchAgentPreset, canViewAgentPreset, changeRuntimeMode, draftMode, modeAccess, readRuntimeModes } from '../../store/chat/runtimeModes'
import { markSessionInUse, workspaceScope } from '../../store/chat/workspace'
import { currentRuntime, runtimeReadError, viewRuntime } from '../../store/chat/runtimes'

export function useRuntimeModes(open: boolean) {
  const { pushToast, useChatStore } = usePane()
  const runtimeId = useChatStore(viewRuntime)
  const deferModes = useChatStore(s => currentRuntime(s)?.capabilities.deferModelPreview === true)
  const deferred = !open && deferModes
  const scope = useChatStore(workspaceScope)
  const restored = useChatStore(s => s.runtimeModeSnapshot?.scope === scope ? s.runtimeModeSnapshot : undefined)
  const draft = useChatStore(draftMode)
  const defaults = useAgentDefaults(useChatStore(s => s.sessionId ? undefined : s.hostId), runtimeId)
  const permission = draft?.patch?.permission ?? defaults?.permission
  const pending = permission ? { permission, ...draft?.patch } : draft?.patch
  const revision = useChatStore(s => s.runtimeModeRevision)
  const [retry, setRetry] = useState(0)
  const [snapshot, setSnapshot] = useState<{ scope: string; revision?: number; state?: RuntimeModes; error?: string }>()
  const current = snapshot?.scope === scope && snapshot.revision === revision ? snapshot : undefined
  const state = current?.state && { ...current.state, ...pending }
  if (state && draft?.agentPreset) state.plan = draft.agentPreset.supportsPlan ? pending?.plan ?? false : undefined
  const { enabled, live, read, reason } = useChatStore(useShallow(s => modeAccess(s, state?.options, undefined, undefined, state?.planDuringTurn)))
  const agentAccess = useChatStore(useShallow(s => agentModeAccess(s, state?.agentPresets)))
  const agentSwitch = useChatStore(canSwitchAgentPreset)
  const agentDraft = useChatStore(canChooseAgentPreset)
  const agentView = useChatStore(canViewAgentPreset)
  const writing = useChatStore(s => !!s.modeWriting)
  useEffect(() => {
    setSnapshot(previous => previous?.error ? undefined : previous)
    if (!read || deferred || writing) return
    let active = true
    const current = () => active && workspaceScope(useChatStore.getState()) === scope
    void readRuntimeModes(useChatStore.getState()).then(state => {
      if (current()) setSnapshot({ scope, revision, state })
    }, (error: unknown) => {
      if (!current() || markSessionInUse(useChatStore.getState(), useChatStore.setState, error)) return
      const message = runtimeReadError(error, '对话模式')
      if (message) setSnapshot({ scope, revision, error: message })
    })
    return () => { active = false }
  }, [useChatStore, scope, read, deferred, writing, live, revision, retry])

  const apply = async (patch: ModePatch) => {
    try {
      const result = await changeRuntimeMode(useChatStore.getState, useChatStore.setState, scope, patch, state?.options, state?.deferred, state?.agentPresets, state?.planDuringTurn)
      if (result) setSnapshot({ scope, revision, state: result })
    } catch (error) {
      const s = useChatStore.getState()
      if (workspaceScope(s) !== scope || markSessionInUse(s, useChatStore.setState, error)) return
      pushToast(error instanceof Error ? error.message : '切换权限失败')
    }
  }
  return {
    runtimeId, enabled, agentSwitch, agentDraft, agentView, draft, live, deferred, writing, reason,
    agentWrite: agentAccess.write, agentReason: agentAccess.reason, agentDuringTurn: agentAccess.duringTurn,
    state, selection: state ?? pending ?? restored, apply, error: current?.error,
    draftPermission: permission,
    retry: () => { setSnapshot(undefined); setRetry(n => n + 1) },
  }
}
