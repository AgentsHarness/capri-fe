import { usePane } from '../../hooks/usePane'
import { useEffect } from 'react'
import { native } from '../../api/rpc/native'
import { useNativeRead } from '../../hooks/useNativeRead'
import { usePendingAction } from '../../hooks/usePendingAction'
import { nid } from '../../store/chat/ids'
import { nativeFor, nativeScope } from '../../store/chat/native'
import { sideQuestionsFor, sideText, type SideQuestion, type SideReply } from '../../store/chat/sideQuestion'

type Side = { id: string; title?: string | { title?: string }; live: boolean; createdAt: number }

export function SideQuestions() {
  const { useChatStore } = usePane()
  const { scope, data } = useNativeRead<Side[]>(native.sideChats)
  const entries = useChatStore(s => scope ? s.entries : undefined)
  useEffect(() => {
    if (!scope || !data?.length) return
    useChatStore.setState(s => {
      const seen = new Set(s.entries.filter(e => e.kind === 'btw').map(e => e.sideId))
      const restored = data.filter(row => !seen.has(row.id)).sort((a, b) => a.createdAt - b.createdAt)
        .map((row): SideQuestion => ({
          id: nid(), kind: 'btw', sideId: row.id, open: false, streaming: row.live,
          question: (typeof row.title === 'string' ? row.title : row.title?.title) || '历史侧问',
        }))
      return restored.length ? { entries: [...s.entries, ...restored] } : s
    })
  }, [useChatStore, data, scope])
  return scope && entries?.filter(e => e.kind === 'btw').map(e => e.sideId && !e.error && (e.streaming || (e.open && !e.answer))
    ? <ReadReply key={e.id} id={e.id} sideId={e.sideId} scope={scope} /> : null)
}

function ReadReply({ scope, id, sideId }: { scope: string; id: string; sideId: string }) {
  const { paneScope } = usePane()
  const { runNative } = nativeFor(paneScope)
  const { patchSide } = sideQuestionsFor(paneScope)
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let timer: number | undefined
    let attempts = 0
    async function read() {
      try {
        const result = await runNative(scope, native.readSide, { id: sideId, limit: 100, visibleOnly: true }, signal) as SideReply
        const events = result.items
        while (events.length < result.total && !signal.aborted) {
          const page = await runNative(scope, native.readSide, { id: sideId, offset: events.length, limit: 100, visibleOnly: true }, signal) as SideReply
          if (!page.items.length) break
          events.push(...page.items)
        }
        if (signal.aborted) return
        const { answer, question } = sideText(events)
        const finished = events.some(event => event.type === 'turn/end')
        const streaming = result.status !== 'idle' || (!finished && !answer && attempts++ < 3)
        patchSide(id, { ...(question && { question }), answer: answer || (streaming ? undefined : '回复已结束'), streaming })
        if (streaming) timer = window.setTimeout(read, 1500)
      } catch (error) {
        if (!signal.aborted) patchSide(id, { error: String(error), streaming: false })
      }
    }
    void read()
    return () => { controller.abort(); window.clearTimeout(timer) }
  }, [runNative, patchSide, scope, id, sideId])
  return null
}

export function SideAction({ entry }: { entry: SideQuestion }) {
  const { paneScope, pushToast, useChatStore } = usePane()
  const { patchSide } = sideQuestionsFor(paneScope)
  const { runNative } = nativeFor(paneScope)
  const stopScope = useChatStore(s => nativeScope(s, native.stopSide))
  const readScope = useChatStore(s => nativeScope(s, native.readSide))
  const { busy, run } = usePendingAction()
  if (entry.streaming && !entry.error) {
    if (!stopScope) return null
    return <button type="button" className="ml-2 px-1 py-1 text-xs font-normal text-gn-cyan" disabled={busy} onClick={e => {
      e.stopPropagation()
      void run('stop', async () => {
        try {
          await runNative(stopScope, native.stopSide, { id: entry.sideId })
          patchSide(entry.id, { streaming: false, answer: entry.answer || '已停止' })
        } catch (error) { pushToast(String(error), { type: 'error' }) }
      })
    }}>停止侧问</button>
  }
  if (!readScope) return null
  return <button type="button" className="ml-2 px-1 py-1 text-xs font-normal text-gn-cyan" disabled={busy} onClick={e => {
    e.stopPropagation()
    patchSide(entry.id, { error: undefined, streaming: true })
  }}>重新读取</button>
}
