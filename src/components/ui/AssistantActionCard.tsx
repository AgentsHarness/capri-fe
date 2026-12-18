import { useEffect, useRef, useState, type ReactNode } from 'react'
import { dshCards } from '../../api/rpc/native/dshSettings'
import { matchRecommendation, readRecommendation } from '../../lib/dshRecommendation'
import { useChatStore } from '../../store/chat'
import { extensionScope } from '../../store/chat/extensions'
import { hasActions, openNative, runNative } from '../../store/chat/native'
import { useUiStore } from '../../store/ui'

export function AssistantActionCard({ source, children }: { source: string; children: ReactNode }) {
  const available = useChatStore(s => hasActions(s, '推荐卡', 'cards'))
  const editable = useChatStore(s => hasActions(s, '推荐卡', 'cardAct'))
  const scope = useChatStore(extensionScope)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const request = useRef<AbortController | null>(null)
  useEffect(() => () => request.current?.abort(), [scope, source])
  const card = available && readRecommendation(source)
  if (!card || (!editable && !card.plugin)) return children

  const open = async (action: 'cardPlugin' | 'cardAct') => {
    if (busy) return
    setBusy(true)
    setError('')
    const controller = new AbortController()
    request.current = controller
    try {
      const cards = await runNative(scope, dshCards, {}, controller.signal)
      if (controller.signal.aborted || useUiStore.getState().overlay) return
      const { cardId, dismissed } = matchRecommendation(card, cards)
      if (action === 'cardAct' && dismissed) {
        setError('该推荐卡已忽略。')
        return
      }
      openNative('推荐卡', { action, draft: card.slot ? { cardId, slot: card.slot } : { cardId } })
    } catch (err) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return <div className="my-2 max-w-lg space-y-1 rounded-lg border border-gn-prompt-border bg-gn-bg-dark px-3 py-2 text-[13px] [overflow-wrap:anywhere]"
    onClick={event => event.stopPropagation()} aria-busy={busy}>
    <strong>{card.title}</strong>
    <div className="text-gn-fg2">{card.brief}</div>
    {card.plugin && <div className="font-mono text-[11px] text-gn-muted">{card.plugin}</div>}
    <div className="flex flex-wrap gap-x-4 text-[12px] text-gn-cyan">
      {card.plugin && <button type="button" disabled={busy} className="min-h-8 disabled:opacity-50" onClick={() => void open('cardPlugin')}>插件详情</button>}
      {editable && <button type="button" disabled={busy} className="min-h-8 disabled:opacity-50" onClick={() => void open('cardAct')}>处理推荐卡</button>}
    </div>
    {error && <div role="alert" className="text-[12px] text-gn-muted">{error}</div>}
  </div>
}
