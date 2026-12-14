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
  return meta ? { type: 'text', text, _meta: meta } : { type: 'text', text }
}

export function parseQueueSnapshot(
  params: unknown,
  prev: QueuedPrompt[],
  drainedIds: Set<string>,
  deletedRows?: Map<string, QueuedPrompt>,
) {
  const runningId = findStringField(params, RUNNING_ID_KEYS)
  const list = findQueueArray(params)
  // 既没有可识别的快照数组、也没有 running 标记 → 不是我们的形状。
  if (!list && !runningId) return null
  const byId = new Map(prev.map((q) => [q.id, q]))
  // 可按 text 对齐的在途行：id 对不上时（host 丢了 meta.promptId、agent
  // 自造 id）用全文匹配把乐观/降级行并进权威 id，避免「广播一条 + 本地
  // 乐观一条」重复两条。每个本地行最多被认领一次。
  // Host-owned entries always keep their promptId. Equal text is not identity.
  const hosted = (params as { hostQueue?: unknown } | null)?.hostQueue === true
  const adoptableByText = hosted ? [] : prev.filter((q) => !q.behavior && (q.optimistic || q.degraded))
  const claimedLocalIds = new Set<string>()
  const built: QueuedPrompt[] = []
  // 解析成功（id+text 齐全）的行数——区分「广播里没有可解析行」与
  // 「行都合法但已被 drainedIds 过滤」，前者才判定为形状不符。
  let parsed = 0
  if (list) {
    for (const raw of list) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue
      const o = raw as Record<string, unknown>
      const id = str(o.id) || str(o.queue_id) || ''
      if (!id) continue
      const text = str(o.text) || str(o.content) || str(o.prompt) || ''
      const known = byId.get(id)
      // 权威条目可以没有正文：agent 侧的 queue text 只由 text blocks 拼成，
      // 纯图片 prompt 因此是空的。本地认得这个 id（乐观回显/降级行）就保留
      // 它的正文与图片继续参与快照；无正文又不认得 → 无从展示，跳过。
      const imageCount = hosted && Number.isSafeInteger(o.imageCount) ? Math.max(0, Math.min(Number(o.imageCount), 1000)) : 0
      if (!text && !known && imageCount <= 0) continue
      parsed++
      // 已出队/已删除的行：stale 广播不得复活它们。
      if (!hosted && drainedIds.has(id)) continue
      // 正在运行的行（防御：某些 agent 版本把 running 行留在 entries
      // 里）——收养逻辑会处理它，不留在镜像队列。
      if (runningId && id === runningId) continue
      const version =
        num(o.version) ?? num(o.queue_version) ?? num(o.queueVersion) ?? num(o.v)
      if (hosted) {
        const images = known?.blocks.filter((b) => b.type === 'image') ?? []
        built.push({
          id, text, version, imageCount, ts: known?.ts ?? Date.now(),
          behavior: o.behavior === 'followUp' ? 'followUp' : 'steer',
          blocks: [{ type: 'text', text }, ...(images.length === imageCount ? images : [])],
        })
        continue
      }
      let existing = known
      if (!existing) {
        // id 未命中：按 text 认领一条尚未占用的乐观/降级行（见上方注释）。
        const hit = adoptableByText.find(
          (q) => !claimedLocalIds.has(q.id) && q.text === text,
        )
        if (hit) {
          existing = hit
          claimedLocalIds.add(hit.id)
        }
      } else if (existing.optimistic || existing.degraded) {
        claimedLocalIds.add(existing.id)
      }
      built.push(
        existing
          ? {
              ...existing,
              // 权威 id 以 server 为准（text 对齐时本地 id 可能不同）。
              id,
              // 无权威的正文（纯图片行）时保留本地正文，且不动 blocks——
              // 本地那份才带真图。
              text: text || existing.text,
              // 权威正文换掉本地 text 块时保留它的 `_meta`（direct-bash 的
              // `bash_command` 标记）——否则出队重发就变成普通 prompt。
              blocks: text
                ? [
                    textBlockWithMeta(existing.blocks[0], text),
                    ...existing.blocks.slice(1),
                  ]
                : existing.blocks,
              // 广播确认：乐观/降级行拿到权威 version，归 agent-owned。
              optimistic: false,
              degraded: false,
              ...(version !== undefined ? { version } : {}),
            }
          : {
              id,
              text,
              blocks: [{ type: 'text', text }],
              ts: num(o.ts) ?? num(o.created_at) ?? num(o.createdAt) ?? Date.now(),
              ...(version !== undefined ? { version } : {}),
            },
      )
    }
  }
  // 快照可应用？（非空数组但无可解析行 = 形状不符 → 跳过快照替换，
  // 收养仍可独立生效。list 为 null = 只有 running 标记的广播 → 同样
  // 不做快照替换，否则空数组会把本地镜像清空。）
  const snapshot: QueuedPrompt[] | null =
    list == null ? null : parsed === 0 && list.length > 0 ? null : built

  // ── 收养：running_prompt_id 命中本地镜像行 ─────────────────────
  // 例外：命中的是本端删除过的行（deletedRunning）时，说明 queue/remove
  // 晚于 agent 出队——删除已经追不上，这条消息正在开它的回合。drainedIds
  // 的「永别」过滤针对的是 stale 广播复活，不能把它吞成一个没有用户行的
  // 隐形回合：照常收养出用户行，并提示删除未生效（settleDeletedRunning）。
  const deletedRunning =
    runningId && drainedIds.has(runningId)
      ? deletedRows?.get(runningId)
      : undefined
  let adoption: QueueAdoption | null = null
  if (runningId && (hosted || deletedRunning || !drainedIds.has(runningId))) {
    let row = byId.get(runningId) ?? deletedRunning
    if (!row) {
      // running id 与本地乐观 id 不同时（meta.promptId 丢失）仍按 text
      // 对齐：QueueChanged 带 runningText。
      const runningText = findStringField(params, RUNNING_TEXT_KEYS)
      if (runningText) {
        row = adoptableByText.find(
          (q) => !claimedLocalIds.has(q.id) && q.text === runningText,
        )
      }
    }
    if (row) {
      claimedLocalIds.add(row.id)
      const text = hosted ? findStringField(params, RUNNING_TEXT_KEYS) ?? row.text : row.text
      adoption = {
        id: row.id,
        text,
        blocks: text === row.text ? row.blocks : [
          { type: 'text', text }, ...row.blocks.filter((b) => b.type === 'image'),
        ],
        fromOptimistic: row.optimistic === true,
      }
    }
  }

  if (snapshot) {
    // 本地在途行（乐观回显 / 降级，FE 侧尚悬而未决）不在快照里 → 保留
    // 显示：agent 从没见过它（RPC 失败降级），或 RPC 结果会结算它。
    // 已被 text 对齐认领 / drained / 收养的行绝不回挂（防重复两条）。
    const snapIds = new Set(snapshot.map((q) => q.id))
    for (const row of prev) {
      if (
        (row.optimistic || row.degraded) &&
        row.id !== runningId &&
        !snapIds.has(row.id) &&
        !claimedLocalIds.has(row.id) &&
        !drainedIds.has(row.id)
      ) {
        snapshot.push(row)
      }
    }
  }

  const remoteImages = adoption && hosted && !adoption.blocks.some((b) => b.type === 'image')
    ? byId.get(adoption.id)?.imageCount : undefined
  return { snapshot, adoption, deletedRunning, remoteImages }
}
