import { isJsonObject } from '../api/rpc/core'

type Recommendation = { title: string; brief: string; plugin?: string; slot?: string; initialContent?: string }

function proposal(item: unknown): Recommendation | undefined {
  if (!isJsonObject(item) || !isJsonObject(item.details)) return
  const { title, brief, action, details } = item
  if (typeof title !== 'string' || !title.trim() || typeof brief !== 'string' || !brief.trim()) return
  const base = { title: title.trim(), brief: brief.trim() }
  if (action === 'enable_official_plugin' && typeof details.name === 'string' && details.name.trim()) {
    const name = details.name.trim()
    const words = name.replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    if (/(?:^|[^a-z0-9])(?:accounts?|billing|balances?|quotas?|credits?|rate[-_ ]?limits?|usage|payments?|subscriptions?)(?:$|[^a-z0-9])/i.test(words)) return
    return { ...base, plugin: name }
  }
  const { slot, initialContent } = details
  if (action === 'create_personalized_page' && (slot === 'sidebar-right' || slot === 'sidebar-left' || slot === 'page') &&
    (initialContent === undefined || typeof initialContent === 'string')) return { ...base, slot, initialContent }
}

export function readRecommendation(text: string) {
  try { return proposal(JSON.parse(text)) } catch { return undefined }
}

// Model output describes a proposal. Only the session's native projection can
// supply its ID. Identical proposals in different turns need an explicit pick.
export function matchRecommendation(card: Recommendation, result: unknown) {
  const matches = Array.isArray(result) ? result.filter(isJsonObject).filter(row => {
    const entry = proposal(row)
    return entry && entry.title === card.title && entry.brief === card.brief && entry.plugin === card.plugin &&
      entry.slot === card.slot && entry.initialContent === card.initialContent
  }) : []
  if (matches.length > 1) throw new Error('有多张相同的推荐卡，请在 Agent 操作的推荐卡列表中按回合选择。')
  const [row] = matches
  if (typeof row?.cardId !== 'string' || !row.cardId) throw new Error('未在当前会话中找到这张推荐卡。')
  return { cardId: row.cardId, dismissed: isJsonObject(row.decision) && row.decision.phase === 'dismissed' }
}
