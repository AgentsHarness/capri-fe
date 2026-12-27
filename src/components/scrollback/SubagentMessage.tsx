import { MessageSquare } from 'lucide-react'
import { usePane } from '../../hooks/usePane'
import { useState } from 'react'
import type { ContentBlock } from '../../api/types/core'
import { imageBlock } from '../../lib/promptAttachments'
import { activityAccess, activityScope } from '../../store/chat/activity'
import { canUseImages } from '../../store/chat/modelCatalog'
import { currentRuntime, viewRuntime } from '../../store/chat/runtimes'
import { fileToDataUrl } from '../composer/pasteChips'
import { ModalShell } from '../panels/host/ModalShell'
import { InlineAction } from '../ui/InlineAction'

export function SubagentMessage({ id, title, canMessage }: { id: string; title: string; canMessage?: boolean }) {
  const { useChatStore } = usePane()
  const allowed = useChatStore(s => activityAccess(s).message && (canMessage ?? currentRuntime(s)?.capabilities.subagentMessageTextOnly !== true))
  const current = useChatStore(activityScope)
  const [scope, setScope] = useState<string>()
  if (!allowed) return null
  return (
    <>
      <InlineAction tone="neutral" label="发消息" title="给子代理发消息" onRun={() => setScope(current)} />
      {scope === current && (
        <span onClick={e => e.stopPropagation()} onMouseDown={e => e.stopPropagation()}>
          <MessageForm id={id} title={title} scope={scope} close={() => setScope(undefined)} />
        </span>
      )}
    </>
  )
}

function MessageForm({ id, title, scope, close }: { id: string; title: string; scope: string; close: () => void }) {
  const { pushToast, transport, useChatStore } = usePane()
  const [draft, setDraft] = useState('')
  const [queue, setQueue] = useState(false)
  const [images, setImages] = useState<File[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const allowImages = useChatStore(s => currentRuntime(s)?.capabilities.subagentMessageTextOnly !== true && canUseImages(s))
  const send = async () => {
    if (busy || (!draft.trim() && !images.length)) return
    setBusy(true)
    setError('')
    try {
      const content: ContentBlock[] = draft.trim() ? [{ type: 'text', text: draft }] : []
      for (const file of images) {
        const { data, mimeType } = await fileToDataUrl(file)
        content.push(imageBlock(data, mimeType, file.name))
      }
      const state = useChatStore.getState()
      if (!state.sessionId || scope !== activityScope(state) || !activityAccess(state).message) return
      if (images.length && !canUseImages(state)) throw new Error('当前模型不支持图片')
      const textOnly = currentRuntime(state)?.capabilities.subagentMessageTextOnly === true
      await transport.messageSubagent({ sessionId: state.sessionId, cwd: state.cwd, runtimeId: viewRuntime(state) }, id, content, queue, textOnly)
      if (scope !== activityScope(useChatStore.getState())) return
      pushToast(queue ? '消息已加入子代理队列' : '已投递给子代理', { type: 'success' })
      close()
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <ModalShell icon={MessageSquare} title="给子代理发消息" onClose={close}>
      <form className="space-y-3 px-4 pb-4 text-[12px] text-gn-fg"
        onKeyDown={e => {
          e.stopPropagation()
          if (e.key === 'Escape' && !e.nativeEvent.isComposing) close()
        }}
        onSubmit={e => { e.preventDefault(); void send() }}>
        <div className="truncate text-gn-muted">{title || id}</div>
        <textarea autoFocus aria-label="子代理消息" className="w-full rounded border border-gn-prompt-border bg-gn-bg-base p-2" rows={4}
          value={draft} disabled={busy} onChange={e => setDraft(e.target.value)} />
        {allowImages && <input type="file" accept="image/*" multiple disabled={busy} className="max-w-full" onChange={e => setImages(Array.from(e.target.files ?? []))} />}
        {error && <p role="alert" className="text-gn-red">{error}</p>}
        <div className="flex items-center justify-between gap-2">
          <label className="flex items-center gap-2"><input type="checkbox" checked={queue} disabled={busy} onChange={e => setQueue(e.target.checked)} />排队到下一轮</label>
          <button type="submit" className="rounded bg-gn-bg-highlight px-3 py-2 text-gn-cyan disabled:opacity-40" disabled={busy || (!draft.trim() && !images.length)}>
            {busy ? '发送中…' : queue ? '加入队列' : '立即发送'}
          </button>
        </div>
      </form>
    </ModalShell>
  )
}
