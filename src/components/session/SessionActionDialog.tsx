import { usePane } from '../../hooks/usePane'
import { useCallback, useEffect, useState } from 'react'
import { workspaceScope } from '../../store/chat/workspace'
import { runtimeOf } from '../../store/chat/runtimes'
import { type Overlay } from '../../store/ui'
import { ConfirmDialog } from '../ui/ConfirmButton'

export function SessionActionDialog() {
  const { useUiStore } = usePane()
  const overlay = useUiStore(s => s.overlay)
  if (overlay?.kind !== 'session-action') return null
  return <SessionAction key={JSON.stringify([overlay.scope, overlay.action, overlay.title])} request={overlay} />
}

function SessionAction({ request }: { request: Extract<Overlay, { kind: 'session-action' }> }) {
  const { useChatStore, useUiStore } = usePane()
  const close = useCallback(() => useUiStore.getState().closeOverlay('session-action'), [useUiStore])
  const [title, setTitle] = useState(request.title)
  const deleting = request.action === 'delete'
  const permanent = useChatStore(s => deleting && runtimeOf(s.sessionId, s) !== 'grok')
  const stale = useChatStore(s => !!s.guestIdentity || workspaceScope(s) !== request.scope)
  useEffect(() => {
    if (stale && useUiStore.getState().overlay === request) close()
  }, [close, useUiStore, request, stale])
  if (stale) return null

  function submit() {
    const state = useChatStore.getState()
    if (request !== useUiStore.getState().overlay || workspaceScope(state) !== request.scope) return
    if (!state.sessionId || state.guestIdentity || (!deleting && !title.trim())) return
    close()
    if (deleting) {
      if (state.cwd) void state.deleteSession(state.sessionId, state.cwd)
    } else {
      void state.renameSession(title.trim())
    }
  }

  return (
    <ConfirmDialog
      action={permanent ? '永久删除' : deleting ? '删除会话' : '重命名会话'}
      message={permanent ? `确定永久删除会话「${title}」及其原生记录？删除后无法恢复。` :
        deleting ? `确定删除会话「${title}」？删除后不可恢复。` : '新的会话标题'}
      destructive={deleting}
      disabled={!deleting && !title.trim()}
      onCancel={close}
      onConfirm={submit}
    >
      {!deleting && (
        <input
          aria-label="新的会话标题"
          className="mt-2 w-full border px-3"
          value={title}
          onFocus={event => event.currentTarget.select()}
          onChange={event => setTitle(event.target.value)}
          onKeyDown={event => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) submit()
          }}
        />
      )}
    </ConfirmDialog>
  )
}
