import type { AccessRole, ContentBlock, ScrollEntry } from '../../api/types'
import { KEY } from '../../lib/keys'
import { loadJSON, removeKey, storageKeys, trySaveJSON } from '../../lib/storage'
import { viewRuntime } from './runtimes'
import type { ChatState } from './types'

export type Delivery = NonNullable<Extract<ScrollEntry, { kind: 'user' }>['delivery']>
export type PromptTarget = {
  account: string
  hostId: string
  runtimeId: string
  cwd: string
  sessionId: string
}
export type LocalPrompt = PromptTarget & {
  promptId: string
  text: string
  blocks?: ContentBlock[]
  steer?: boolean
  questionTimeoutSecs: number
  delivery: Delivery
  at: number
}

let account = ''

export function setPromptAccount(origin: string, identity: 'local' | AccessRole | null) {
  const owner = identity === 'local' ? 'local' : identity?.role === 'admin' ? 'admin'
    : identity?.role === 'user' && identity.user.id ? 'user:' + identity.user.id : ''
  account = owner ? JSON.stringify([origin, owner]) : ''
}

export function promptTarget(state: ChatState): PromptTarget | undefined {
  const hostId = state.hostId
  const runtimeId = viewRuntime(state)
  const cwd = state.sessionId ? state.cwd : state.emptyCwd
  if (!account || state.guestIdentity || !hostId || !runtimeId || !cwd ||
      (state.selectedHostId && state.selectedHostId !== hostId)) return
  return { account, hostId, runtimeId, cwd, sessionId: state.sessionId ?? '' }
}

export function targetKey(target: PromptTarget) {
  return JSON.stringify([target.account, target.hostId, target.runtimeId, target.cwd, target.sessionId])
}

export function currentTargetKey(state: ChatState) {
  const target = promptTarget(state)
  return target && targetKey(target)
}

export function localItems<Target extends PromptTarget>(prefix: string, state: ChatState) {
  if (!account || state.guestIdentity || !state.hostId || (state.selectedHostId && state.selectedHostId !== state.hostId)) return []
  const items: Target[] = []
  for (const key of storageKeys(prefix)) {
    const record = loadJSON<Target | null>(key, null)
    if (record?.account === account && record.hostId === state.hostId && typeof record.sessionId === 'string' &&
        typeof record.cwd === 'string' && typeof record.runtimeId === 'string') items.push(record)
  }
  return items
}

export const deliveryChange = 'capri-delivery-change'

function notifyDelivery() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(deliveryChange))
}

function promptKey(target: PromptTarget, promptId: string) {
  return KEY.delivery + targetKey(target) + '.' + promptId
}

export function pendingPrompt(target: PromptTarget, promptId: string) {
  const record = loadJSON<LocalPrompt | null>(promptKey(target, promptId), null)
  return record?.promptId === promptId && targetKey(record) === targetKey(target) ? record : null
}

export function trackPrompt(state: ChatState, prompt: Pick<LocalPrompt, 'promptId' | 'text' | 'blocks' | 'steer' | 'questionTimeoutSecs'>) {
  const target = promptTarget(state)
  if (!target?.sessionId) return
  const key = promptKey(target, prompt.promptId)
  const record: LocalPrompt = { ...target, ...prompt, at: Date.now(), delivery: 'sending' }
  if (!trySaveJSON(key, record)) {
    trySaveJSON(key, { ...record, blocks: undefined, text: record.text.slice(0, 120) })
  }
  notifyDelivery()
  return target
}

const deliveryOrder: Record<Delivery, number> = {
  sending: 0, unknown: 1, not_delivered: 2, accepted: 3, queued: 4, running: 5, finished: 6,
}

export function dismissReceipt(item: LocalPrompt) {
  if (item.account !== account || pendingPrompt(item, item.promptId)?.delivery !== 'finished') return
  removeKey(promptKey(item, item.promptId))
  notifyDelivery()
}

export function updateDelivery(target: PromptTarget | undefined, promptId: string, delivery: Delivery, retainReceipt = false) {
  if (!target || target.account !== account) return
  const record = pendingPrompt(target, promptId)
  if (!record || deliveryOrder[record.delivery] >= deliveryOrder[delivery]) return
  const key = promptKey(target, promptId)
  if (delivery === 'finished' && retainReceipt) {
    trySaveJSON(key, { ...record, delivery, text: record.text.slice(0, 100), blocks: undefined })
  } else if (delivery === 'finished') removeKey(key)
  else trySaveJSON(key, { ...record, delivery })
  notifyDelivery()
}

export function deliveryEntries(entries: ScrollEntry[], promptId: string, delivery: Delivery) {
  let changed = false
  const updated = entries.map(entry => {
    if (entry.kind !== 'user' || entry.promptId !== promptId ||
        (entry.delivery && deliveryOrder[entry.delivery] >= deliveryOrder[delivery])) return entry
    changed = true
    return { ...entry, delivery, retryBlocks: undefined }
  })
  return changed ? updated : entries
}
