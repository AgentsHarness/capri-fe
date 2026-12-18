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
