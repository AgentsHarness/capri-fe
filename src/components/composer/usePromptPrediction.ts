import { useCallback, useEffect, useRef } from 'react'
import { native } from '../../api/rpc/native'
import { usePane } from '../../hooks/usePane'
import { applyPromptPrediction } from '../../store/chat/followUps'
import { nativeBusy, nativeFor, nativeScope } from '../../store/chat/native'
import { workspaceScope } from '../../store/chat/workspace'
import { useFePrefs } from '../../store/historyPins'

export function usePromptPrediction(guest: boolean) {
  const { paneScope, useChatStore } = usePane()
  const { runNative } = nativeFor(paneScope)
  const enabled = useFePrefs(s => s.fePrefs.codexPrediction !== false)
  const prediction = useChatStore(s => s.lastCompletedTurn?.prediction)
  const scope = useChatStore(s => {
    if (!s.lastCompletedTurn?.prediction || nativeBusy(s, native.predictPrompt)) return
    if (s.runtimeModeSnapshot?.scope === workspaceScope(s) && (s.runtimeModeSnapshot.plan || s.runtimeModeSnapshot.agentPreset === 'plan')) return
    return nativeScope(s, native.predictPrompt)
  })
  const requested = useRef<{ scope: string; prediction: NonNullable<typeof prediction> } | null>(null)

  const dismiss = useCallback(() => {
    const turn = useChatStore.getState().lastCompletedTurn
    if (turn && prediction && turn.prediction === prediction) {
      useChatStore.setState({ lastCompletedTurn: { ...turn, prediction: undefined } })
    }
  }, [prediction, useChatStore])

  useEffect(() => {
    if (!prediction || !enabled || guest || !scope || prediction.text) return
    if (requested.current?.prediction === prediction && requested.current.scope === scope) return
    // Schedule once per completed turn. Editing only affects visibility.
    const timer = window.setTimeout(() => {
      if (useChatStore.getState().lastCompletedTurn?.prediction !== prediction) return
      const current = { scope, prediction }
      requested.current = current
      const { sourceTurnId, catchUp } = prediction
      const params = catchUp ? { sourceTurnId, generationTrigger: 'catch_up' } : { sourceTurnId }
      void runNative(scope, native.predictPrompt, params).then(result => {
        // A completed sample is returned directly. Pending samples arrive via follow_ups.
        if (!result || typeof result !== 'object' || !('prediction' in result) || !('sourceTurnId' in result)) return
        const state = useChatStore.getState()
        if (state.lastCompletedTurn?.prediction === prediction) {
          applyPromptPrediction(useChatStore.setState, state, result.sourceTurnId, result.prediction)
        }
      }).catch(() => {
        if (requested.current === current) requested.current = null
        const state = useChatStore.getState()
        if (state.lastCompletedTurn?.prediction === prediction &&
            !nativeBusy(state, native.predictPrompt) &&
            nativeScope(state, native.predictPrompt) === scope) {
          dismiss()
        }
      })
    }, prediction.catchUp ? 500 : 0)
    return () => window.clearTimeout(timer)
  }, [enabled, guest, prediction, scope, useChatStore, runNative, dismiss])

  return { text: enabled && !guest && scope ? prediction?.text : undefined, dismiss }
}
