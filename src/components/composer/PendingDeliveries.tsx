import { useEffect, useState } from 'react'
import { usePane } from '../../hooks/usePane'
import { KEY } from '../../lib/keys'
import { checkDeliveries, deliveryLabel, savedPrompts } from '../../store/chat/checkDeliveries'
import { currentTargetKey, deliveryChange, dismissReceipt, pendingPrompt, targetKey, type LocalPrompt } from '../../store/chat/localPrompts'
import { hostDisconnected } from '../../store/chat/runtimes'

export function PendingDeliveries() {
  const { useChatStore, usePromptQueue } = usePane()
  const key = useChatStore(currentTargetKey)
  const connected = useChatStore(state => !hostDisconnected(state) && !state.historyLoading && !state.guestIdentity)
  const epoch = useChatStore(state => state.workspaceEpoch)
  const [items, setItems] = useState<LocalPrompt[]>([])
  useEffect(() => {
    const refresh = () => setItems(savedPrompts(useChatStore.getState()))
    const sync = (event: StorageEvent) => {
      if (event.key?.startsWith(KEY.delivery)) refresh()
    }
    refresh()
    window.addEventListener('storage', sync)
    window.addEventListener(deliveryChange, refresh)
    return () => {
      window.removeEventListener('storage', sync)
      window.removeEventListener(deliveryChange, refresh)
    }
  }, [key, epoch, useChatStore])
  useEffect(() => {
    if (!connected || !key || !items.some(item => targetKey(item) === key &&
        item.delivery !== 'not_delivered' && item.delivery !== 'finished')) return
    const check = () => {
      if (!document.hidden) void checkDeliveries(useChatStore.getState, useChatStore.setState)
    }
    const timer = setTimeout(check, 500)
    const retry = setTimeout(check, 7000)
    return () => {
      clearTimeout(timer)
      clearTimeout(retry)
    }
  }, [items, connected, epoch, key, useChatStore])
  const queue = usePromptQueue(state => state.queue)
  const visible = useChatStore(state => items.length > 0 ? state.entries : undefined)
  const host = useChatStore(state => state.hostId)
  const busy = useChatStore(state => state.conn === 'busy')
  const unshown = items.filter(item => item.hostId === host && (item.delivery !== 'finished' || targetKey(item) === key) &&
    !queue.some(row => row.id === item.promptId) &&
    !visible?.some(row => row.kind === 'user' && row.promptId === item.promptId && row.delivery))
  if (!unshown.length) return null
  return (
    <div className="max-h-32 overflow-y-auto text-xs text-gn-muted">
      {unshown.map(item => {
        const current = key === targetKey(item)
        const retry = item.delivery === 'not_delivered'
        const finished = item.delivery === 'finished'
        return (
          <div key={item.promptId} className="flex items-center gap-2 px-2 py-1">
            <span className={`shrink-0 ${finished ? 'text-gn-muted' : 'text-gn-orange'}`}>
              {item.delivery === 'running' || item.delivery === 'queued' ? '上次确认 · ' : ''}
              {deliveryLabel[item.delivery === 'sending' ? 'unknown' : item.delivery]}
            </span>
            <span className="min-w-0 flex-1 truncate" title={item.cwd}>{item.text || '图片消息'}</span>
            {!current && <button type="button" disabled={!connected} className="min-h-8 shrink-0 text-gn-cyan" onClick={() => {
              const state = useChatStore.getState()
              if (state.hostId === item.hostId && !state.guestIdentity) void state.continueSession(item.sessionId, item.cwd)
            }}>查看原会话</button>}
            {finished && <button type="button" className="min-h-8 shrink-0 text-gn-cyan"
              onClick={() => dismissReceipt(item)}>收起回执</button>}
            {current && !retry && !finished && <button type="button" disabled={!connected} className="min-h-8 shrink-0 text-gn-cyan"
              onClick={() => void checkDeliveries(useChatStore.getState, useChatStore.setState, item.promptId)}>核对</button>}
            {current && retry && item.blocks && <button type="button" disabled={!connected || (!!item.steer && !busy)}
              className="min-h-8 shrink-0 text-gn-cyan disabled:opacity-50" onClick={() => {
                const state = useChatStore.getState()
                if (currentTargetKey(state) !== targetKey(item) || pendingPrompt(item, item.promptId)?.delivery !== 'not_delivered') return
                void state.send(item.text, item.blocks, { promptId: item.promptId, questionTimeoutSecs: item.questionTimeoutSecs, steer: item.steer })
              }}>重试</button>}
          </div>
        )
      })}
    </div>
  )
}
