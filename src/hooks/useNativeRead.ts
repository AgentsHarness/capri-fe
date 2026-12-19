import { usePane } from './usePane'
import { useCallback, useEffect, useState } from 'react'
import type { NativeAction } from '../api/rpc/native'
import { nativeFor, nativeScope } from '../store/chat/native'

const empty = {}

/** Keep a previous value only during refresh of the exact same session and request. */
export function useNativeRead<T>(item: NativeAction, params: Record<string, unknown> = empty, enabled = true) {
  const { paneScope, useChatStore } = usePane()
  const { runNative } = nativeFor(paneScope)
  const scope = useChatStore(s => enabled ? nativeScope(s, item) : undefined)
  const [revision, setRevision] = useState(0)
  const refresh = useCallback(() => setRevision(r => r + 1), [])
  const [result, setResult] = useState<{
    scope: string; item: NativeAction; params: typeof params; revision: number; data?: T; error?: string
  }>()
  useEffect(() => {
    if (!scope) {
      setResult(undefined)
      return
    }
    const controller = new AbortController()
    const { signal } = controller
    const request = { scope, item, params, revision }
    void runNative(scope, item, params, signal).then(data => {
      if (!signal.aborted) setResult({ ...request, data: data as T })
    }, error => {
      if (!signal.aborted) setResult({ ...request, error: error instanceof Error ? error.message : String(error) })
    })
    return () => controller.abort()
  }, [runNative, scope, item, params, revision])
  const current = result && result.scope === scope && result.item === item && result.params === params ? result : undefined
  return { scope, data: current?.data, error: current?.error, loading: !!scope && current?.revision !== revision, refresh }
}
