import { pickedPaths, promptTextBlock } from '../lib/promptAttachments'
import type { ContentBlock } from '../api/types/core'
import type { QueuedPrompt, QueueAdoption } from './promptQueue'

function str(v: unknown): string | undefined {
  return typeof v === 'string' && v ? v : undefined
}

function num(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

/**
 * Depth-first search for a `queue: unknown[]` field in the queue_changed
 * params (walks `result` / `data` / `payload` envelopes — the params
 * shape is not part of any contract and varies by agent version).
 * 新 agent 广播（QueueChanged wire）用 `entries`，旧形状用 `queue`，
 * 再兜底 `items`。
 */
function findQueueArray(root: unknown): unknown[] | null {
  const seen = new Set<unknown>()
  const walk = (v: unknown, depth: number): unknown[] | null => {
    if (v == null || depth > 5) return null
    if (typeof v !== 'object' || Array.isArray(v)) return null
    if (seen.has(v)) return null
    seen.add(v)
    const o = v as Record<string, unknown>
    if (Array.isArray(o.entries)) return o.entries
    if (Array.isArray(o.queue)) return o.queue
    if (Array.isArray(o.items)) return o.items
    for (const k of ['result', 'data', 'payload']) {
      const found = walk(o[k], depth + 1)
      if (found) return found
    }
    return null
  }
  return walk(root, 0)
}

/** running 标记的字段名：新 agent camelCase，旧形状 / 信封走查兜底 snake_case。 */
const RUNNING_ID_KEYS = ['runningPromptId', 'running_prompt_id', 'runningId', 'running_prompt']
const RUNNING_TEXT_KEYS = ['runningText', 'running_text']

/**
 * 在广播 params 中深度优先找第一个非空字符串字段（result / data / payload /
 * params 信封都走查——广播形状不属任何约定，随 agent 版本变化）。
 */
function findStringField(root: unknown, keys: readonly string[]): string | undefined {
  const seen = new Set<unknown>()
  const walk = (v: unknown, depth: number): string | undefined => {
    if (v == null || depth > 5 || typeof v !== 'object' || Array.isArray(v) || seen.has(v)) {
      return undefined
    }
    seen.add(v)
    const o = v as Record<string, unknown>
    for (const k of keys) {
      const val = o[k]
      if (typeof val === 'string' && val) return val
    }
    for (const k of ['result', 'data', 'payload', 'params']) {
      const found = walk(o[k], depth + 1)
      if (found) return found
    }
    return undefined
  }
  return walk(root, 0)
}

/** 重建 text 块时保住原块的 `_meta`（bash 标记 / displayText 等）。 */
export function textBlockWithMeta(prev: ContentBlock | undefined, text: string): ContentBlock {
  const meta = (prev as { _meta?: Record<string, unknown> } | undefined)?._meta
  const paths = prev && pickedPaths([prev])
  return promptTextBlock(text, paths ?? [], meta)
}

// Preserve the original block sequence and metadata for an unchanged row.
// Multi-block prompts have no unambiguous single text edit.
export function queueBlocks(row: QueuedPrompt | undefined, text: string, imageCount?: number): ContentBlock[] {
  if (!row) return [{ type: 'text', text }]
  const images = row.blocks.filter(b => b.type === 'image')
  const keepImages = imageCount == null || imageCount === images.length
  const texts = row.blocks.filter(b => b.type === 'text')
  if (keepImages && (row.text === text || texts.length > 1)) return row.blocks
  const blocks = keepImages ? row.blocks : row.blocks.filter(b => b.type !== 'image')
  if (!texts.length) return [{ type: 'text', text }, ...blocks]
  return blocks.map(b => b.type === 'text' ? textBlockWithMeta(b, text) : b)
}

export function parseQueueSnapshot(params: unknown, prev: QueuedPrompt[]) {
  const runningId = findStringField(params, RUNNING_ID_KEYS)
  const list = findQueueArray(params)
  if (!list && !runningId) return null
  const data = params as Record<string, unknown>
  const hosted = data.hostQueue === true
  const byId = new Map(prev.map(q => [q.id, q]))
  const ids = new Set<string>()
  const built: QueuedPrompt[] = []
  for (const raw of list ?? []) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const o = raw as Record<string, unknown>
    const id = str(o.id) || str(o.queue_id)
    if (!id || ids.has(id)) continue
    const known = byId.get(id)
    const text = str(o.text) ?? str(o.content) ?? str(o.prompt) ?? ''
    const imageCount = Number.isSafeInteger(o.imageCount) ? Math.max(0, Math.min(Number(o.imageCount), 1000)) : undefined
    if (!text && !known && !imageCount) continue
    ids.add(id)
    if (runningId === id) continue
    const version = num(o.version) ?? num(o.queue_version) ?? num(o.queueVersion) ?? num(o.v)
    if (known?.version != null && version != null && version < known.version) return null
    const body = text || (!hosted ? known?.text : '') || ''
    built.push({
      id, text: body, version, imageCount, ts: known?.ts ?? num(o.ts) ?? num(o.created_at) ?? num(o.createdAt) ?? Date.now(),
      blocks: queueBlocks(known, body, imageCount), optimistic: false, degraded: false,
      editable: o.editable !== false && (o.kind == null || o.kind === 'prompt'),
      ...(hosted ? { behavior: o.behavior === 'followUp' ? 'followUp' : 'steer' } : {}),
      ...(hosted && o.submitted === true ? { submitted: true } : {}),
    })
  }
  const snapshot = list && (!list.length || ids.size) ? built : null
  // Lock/release notifications can rebroadcast an unchanged native queue.
  // A fresh revision alone does not confirm a pending mutation.
  if (snapshot && !hosted) {
    const orderChanged = snapshot.length !== prev.length || snapshot.some((row, i) => row.id !== prev[i].id)
    for (const row of snapshot) {
      const prior = byId.get(row.id)
      if (!prior?.pending || prior.version !== row.version || prior.text !== row.text) continue
      if (prior.pending !== '队列排序' || !orderChanged) row.pending = prior.pending
    }
  }
  const row = runningId ? byId.get(runningId) : undefined
  let adoption: QueueAdoption | null = null
  if (row) {
    const text = findStringField(params, RUNNING_TEXT_KEYS) ?? row.text
    adoption = { id: row.id, text, blocks: queueBlocks(row, text), fromOptimistic: row.optimistic === true }
  }
  const settled = new Set(Array.isArray(data.settledPromptIds) ? data.settledPromptIds : [])
  if (snapshot) {
    for (const q of prev) {
      if ((q.optimistic || q.degraded || q.uncertain) && q.id !== runningId && !ids.has(q.id) && !settled.has(q.id)) {
        snapshot.push(q)
      }
    }
  }
  const remoteImages = adoption && !adoption.blocks.some(b => b.type === 'image') ? row?.imageCount : undefined
  return { snapshot, adoption, remoteImages, hosted, runningId, revision: num(data.queueRevision), steer: data.steer !== false }
}
