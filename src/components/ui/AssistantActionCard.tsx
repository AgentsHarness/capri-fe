import type { ReactNode } from 'react'
import { readRecommendation } from '../../lib/dshRecommendation'
import { useCodexTheme } from '../../store/theme'

export function AssistantActionCard({ source, children }: { source: string; children: ReactNode }) {
  const codexTheme = useCodexTheme()
  const card = readRecommendation(source)
  if (!card) return children
  return <div
    className={`my-2 max-w-lg space-y-1 [overflow-wrap:anywhere] ${
      codexTheme
        ? 'rounded-lg border border-gn-prompt-border bg-gn-bg-dark px-3 py-2 text-[13px]'
        : 'rounded-r-[4px] border-l-2 border-gn-cyan/75 bg-gn-bg-code py-1.5 pl-3 pr-2.5 font-mono text-[12px]'
    }`}
    onClick={event => event.stopPropagation()}
  >
    <strong className={codexTheme ? '' : 'font-medium text-gn-fg'}>{card.title}</strong>
    <div className="text-gn-fg2">{card.brief}</div>
    {card.plugin && <div className="font-mono text-[11px] text-gn-muted">{card.plugin}</div>}
  </div>
}
