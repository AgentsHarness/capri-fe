import { KEY } from '../../lib/keys'
import { paneOf } from '../paneScope'
import { queueFor } from '../promptQueue'
import { toastFor } from '../toast'
import { hostDisconnected } from './runtimes'
import {
  currentTargetKey, deliveryEntries, localItems, pendingPrompt, targetKey, updateDelivery,
  type Delivery, type LocalPrompt,
} from './localPrompts'
import type { ChatState, SetState } from './types'

export const deliveryLabel: Record<Delivery, string> = {
  sending: '发送中', accepted: 'Host 已受理', queued: '已排队', running: '执行中',
  finished: '已结束', not_delivered: '未送达', unknown: '送达待确认',
}

export function savedPrompts(state: ChatState) {
  return localItems<LocalPrompt>(KEY.delivery, state)
    .filter(row => !!row.promptId && typeof row.text === 'string' && Object.hasOwn(deliveryLabel, row.delivery))
    .sort((left, right) => left.at - right.at)
}

export async function checkDeliveries(get: () => ChatState, set: SetState, only?: string) {
  const state = get()
  const key = currentTargetKey(state)
  const { transport } = paneOf(get)
  if (!key || !state.sessionId || hostDisconnected(state) || state.historyLoading) return
  const items = savedPrompts(state).filter(row => targetKey(row) === key &&
    row.delivery !== 'not_delivered' && row.delivery !== 'finished' && (!only || row.promptId === only))
  if (!items.length) return
  const { reconcileQueue, usePromptQueue } = queueFor(get)
  await reconcileQueue()
  const current = () => get().workspaceEpoch === state.workspaceEpoch && currentTargetKey(get()) === key
  for (const item of items) {
    if (!current()) return
    const { promptId } = item
    const queued = usePromptQueue.getState().queue.find(row => row.id === promptId)
    const inQueue = queued && !queued.optimistic && !queued.uncertain && !queued.degraded
    const receipt = inQueue ? 'queued'
      : await transport.promptStatus(item.hostId, item.sessionId, promptId).catch(() => 'unknown' as const)
    if (!current()) return
    const saved = pendingPrompt(item, promptId)
    if (!saved || saved.at !== item.at) continue
    const entry = get().entries.find(row => row.kind === 'user' && row.promptId === promptId)
    const inHistory = entry?.kind === 'user' && entry.msgSeq != null
    if (receipt === 'unknown' && !inHistory && saved.delivery === 'sending' && (entry || queued) && Date.now() - item.at < 6000) continue
    const delivery = receipt !== 'unknown' ? receipt
      : inHistory && (saved.delivery === 'sending' || saved.delivery === 'unknown') ? 'accepted'
      : saved.delivery === 'sending' ? 'unknown' : saved.delivery
    updateDelivery(item, promptId, delivery, !entry)
    if (only) toastFor(get).pushToast(receipt === 'unknown' && !inHistory ? '暂无可核对的回执，请查看原会话' : deliveryLabel[delivery])
    if (queued && usePromptQueue.getState().queue.includes(queued) && (delivery === 'accepted' || delivery === 'running' || delivery === 'finished')) {
      usePromptQueue.setState(queue => ({
        queue: delivery === 'accepted'
          ? queue.queue.map(row => row === queued ? { ...row, optimistic: true, accepted: true, uncertain: false } : row)
          : queue.queue.filter(row => row !== queued),
      }))
    }
    if (entry && !get().historyLoading) {
      const latest = get()
      const entries = deliveryEntries(latest.entries, promptId, delivery)
      if (entries === latest.entries) continue
      const confirmed = delivery !== 'unknown'
      set({
        entries: confirmed ? entries.filter(row => row.kind !== 'error' || row.retryUserId !== entry.id) : entries,
        ...(delivery === 'running' && latest.currentPromptId === promptId && latest.lastSentPromptId === entry.id
          ? { conn: 'busy', phaseText: 'Agent 执行中', turnStartedAt: latest.turnStartedAt ?? item.at } : {}),
        ...(delivery === 'finished' && latest.currentPromptId === promptId && latest.lastSentPromptId === entry.id
          ? { currentPromptId: undefined, pendingOptimisticUserId: undefined, turnStartedAt: undefined,
            conn: 'ready', phaseText: '回合已结束', promptAcceptedAt: undefined } : {}),
        ...(confirmed && latest.lastSentPromptId === entry.id && latest.statusText.startsWith('消息送达状态未知')
          ? { statusText: '' } : {}),
      })
    }
  }
}
