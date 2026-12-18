import type { ReactNode } from 'react'
import { readRecommendation } from '../../lib/dshRecommendation'

export function AssistantActionCard({ source, children }: { source: string; children: ReactNode }) {
  const card = readRecommendation(source)
  if (!card) return children
  return <div className="my-2 max-w-lg space-y-1 rounded-lg border border-gn-prompt-border bg-gn-bg-dark px-3 py-2 text-[13px] [overflow-wrap:anywhere]"
    onClick={event => event.stopPropagation()}>
    <strong>{card.title}</strong>
    <div className="text-gn-fg2">{card.brief}</div>
    {card.plugin && <div className="font-mono text-[11px] text-gn-muted">{card.plugin}</div>}
  </div>
}
