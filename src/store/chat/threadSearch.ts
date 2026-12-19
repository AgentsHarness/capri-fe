import { paneService } from '../paneScope'
import type { ScrollEntry } from '../../api/types/scroll'
import { native } from '../../api/rpc/native'
import { chatFor } from './store'
import { nativeScope } from './native'

export type ThreadHit = {
  itemId: string
  turnId: string
  branchEntryId?: string
  snippet: string
  snippetMatchRange: { start: number; end: number }
}

// History carries a stable turn anchor on the last assistant message. A live
// reply or older Host may lack anchors, so allow only unambiguous text matches.
export function findThreadEntry(entries: ScrollEntry[], hit: ThreadHit, complete: boolean) {
  let start = 0
  let end = entries.length
  if (hit.branchEntryId) {
    const anchor = entries.findIndex(e => e.kind === 'assistant' && e.branchEntryId === hit.branchEntryId)
    if (anchor >= 0) {
      end = anchor + 1
      start = anchor
      while (start > 0) {
        const e = entries[start]
        if (e.kind === 'user' && !e.isInterjection) break
        start--
      }
    } else if (!complete) return
  } else if (!complete) return
  const text = hit.snippet.trim()
  const matches = entries.slice(start, end).filter(e => (e.kind === 'user' || e.kind === 'assistant') && text && e.text.includes(text))
  if (matches.length === 1) return matches[0].id
}

export const threadSearchFor = paneService((pane) => {
  const { useChatStore } = chatFor(pane)

  async function selectThreadHit(scope: string, hit: ThreadHit, signal: AbortSignal) {
    const get = useChatStore.getState
    for (let page = 0; page <= 300; page++) {
      const state = get()
      if (signal.aborted || nativeScope(state, native.searchThread) !== scope) return false
      const id = findThreadEntry(state.entries, hit, !state.historyHasMore)
      if (id) {
        state.selectEntry(id)
        return true
      }
      if (!state.historyHasMore || state.historyLoadingMore || page === 300) break
      const before = state.historyLoadedStart
      await state.loadMoreHistory(undefined)
      if (get().historyLoadedStart === before) break
    }
    throw new Error('暂时无法定位该消息，请刷新会话后重试')
  }

  return { selectThreadHit }
})

export const { selectThreadHit } = threadSearchFor()
