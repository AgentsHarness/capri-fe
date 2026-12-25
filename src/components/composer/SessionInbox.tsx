import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { usePane } from '../../hooks/usePane'
import type { InboxItem } from '../../api/types/extensions'
import { extensionScope, feature } from '../../store/chat/extensions'
import { COMPOSER_BODY_PAD_LEFT_PX } from '../../theme/layout'

function inboxLabel(item: InboxItem): string {
  const text = item.text.trim()
  if (item.type === 'compaction') return text || '[压缩]'
  if (item.type === 'move') return text ? `[迁移] ${text}` : '[迁移]'
  if (text) return text
  if (item.imageCount && item.imageCount > 0) return '[图片]'
  return `[${item.type}]`
}

export function SessionInbox({ readonly = false }: { readonly?: boolean }) {
  const { useChatStore } = usePane()
  const scope = useChatStore(extensionScope)
  const sessionId = useChatStore(s => s.sessionId)
  const cwd = useChatStore(s => s.cwd)
  const canList = useChatStore(s => !!feature(s, 'inbox'))
  const items = useChatStore(s => s.sessionInbox)
  if (!canList || !sessionId || !items) return null
  return <SessionInboxInner key={`${scope}:${sessionId}`} sessionId={sessionId} cwd={cwd} items={items} readonly={readonly} />
}

function SessionInboxInner({
  sessionId, cwd, items, readonly,
}: {
  sessionId: string
  cwd?: string
  items: InboxItem[]
  readonly: boolean
}) {
  const { pushToast, useChatStore } = usePane()
  const canManage = useChatStore(s => !readonly && !!feature(s, 'manageInbox'))
  const [busyId, setBusyId] = useState<string>()

  useEffect(() => {
    let alive = true
    const load = () => {
      const slot = feature(useChatStore.getState(), 'inbox')
      if (!slot) return
      void slot.list(sessionId, cwd).then(next => {
        if (!alive || useChatStore.getState().sessionId !== sessionId) return
        useChatStore.setState({ sessionInbox: next })
      }).catch(() => {})
    }
    load()
    window.addEventListener('focus', load)
    return () => {
      alive = false
      window.removeEventListener('focus', load)
    }
  }, [useChatStore, sessionId, cwd])

  if (items.length === 0) return null

  const toggleDelivery = async (item: InboxItem) => {
    const slot = feature(useChatStore.getState(), 'manageInbox')
    if (!slot || busyId) return
    const next = item.delivery === 'steer' ? 'queue' : 'steer'
    setBusyId(item.id)
    try {
      await slot.setDelivery(sessionId, item.id, next, cwd)
      if (useChatStore.getState().sessionId === sessionId) {
        useChatStore.setState(s => ({
          sessionInbox: s.sessionInbox.map(row => row.id === item.id ? { ...row, delivery: next } : row),
        }))
      }
    } catch (e) {
      pushToast(e instanceof Error ? e.message : String(e), { type: 'error' })
    } finally {
      setBusyId(undefined)
    }
  }

  const cancelItem = async (item: InboxItem) => {
    const slot = feature(useChatStore.getState(), 'manageInbox')
    if (!slot || busyId) return
    setBusyId(item.id)
    try {
      await slot.cancel(sessionId, item.id, cwd)
      if (useChatStore.getState().sessionId === sessionId) {
        useChatStore.setState(s => ({
          sessionInbox: s.sessionInbox.filter(row => row.id !== item.id),
        }))
      }
    } catch (e) {
      pushToast(e instanceof Error ? e.message : String(e), { type: 'error' })
    } finally {
      setBusyId(undefined)
    }
  }

  return (
    <div
      className="select-none pb-1.5 pr-1 font-ui text-[12.5px] leading-[1.4]"
      style={{ paddingLeft: COMPOSER_BODY_PAD_LEFT_PX }}
      aria-label="待投递消息"
    >
      <div className="gn-no-scrollbar flex max-h-32 flex-col gap-1 overflow-y-auto">
        {items.map(item => {
          const isSteer = item.delivery === 'steer'
          const label = inboxLabel(item)
          const busy = busyId === item.id
          const imageTag = item.imageCount && item.imageCount > 0 && label !== '[图片]'
            ? (item.imageCount === 1 ? '[image]' : `[image ${item.imageCount}]`)
            : undefined
          return (
            <div key={item.id} className="flex min-h-6 items-center gap-1.5">
              {canManage ? (
                <button
                  type="button"
                  disabled={!!busyId}
                  onClick={() => void toggleDelivery(item)}
                  className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] transition-colors disabled:opacity-50 ${
                    isSteer
                      ? 'bg-gn-bg-highlight text-gn-cyan'
                      : 'text-gn-fg2 hover:bg-gn-bg-highlight hover:text-gn-fg'
                  }`}
                  title={isSteer ? '切换为队列' : '切换为引导'}
                >
                  {isSteer ? '引导' : '队列'}
                </button>
              ) : (
                <span className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] ${isSteer ? 'bg-gn-bg-highlight text-gn-cyan' : 'text-gn-fg2'}`}>
                  {isSteer ? '引导' : '队列'}
                </span>
              )}
              <span className="min-w-0 flex-1 truncate text-gn-gray" title={label}>
                {label}
                {imageTag ? <span className="ml-1 text-[10px] text-gn-cyan">{imageTag}</span> : null}
              </span>
              {canManage ? (
                <button
                  type="button"
                  disabled={!!busyId || busy}
                  onClick={() => void cancelItem(item)}
                  aria-label={`取消待投递消息 ${label}`}
                  title="取消"
                  className="shrink-0 rounded p-1 text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-red disabled:opacity-50"
                >
                  <X size={13} aria-hidden />
                </button>
              ) : null}
            </div>
          )
        })}
      </div>
    </div>
  )
}
