import { create } from 'zustand'
import type { ContentBlock } from '../api/types'
import { transport } from '../api/client'
import { imageSrc } from './chat/format'
import { pushToast } from './toast'
import { runtimeOf } from './chat/runtimes'
import { parseQueueSnapshot, textBlockWithMeta } from './promptQueueSnapshot'

// Grok edits are optimistic. Host-owned follow-ups wait for queue_changed:
// a stale action may have lost the race with delivery or another client.
export type QueuedPrompt = {
  id: string
  /** Only host-managed queues distinguish mutable follow-ups from native steers. */
  behavior?: 'steer' | 'followUp'
  /** Other clients see attachment counts, not the owner's image payloads. */
  imageCount?: number
  /**
   * The prompt's real text body — '' for an image-only prompt. Display
   * adds one `[image …]` marker per image block (see `imageMarkerLabels`);
   * the labels never enter this field, and the wire blocks always hold
   * the real images.
   */
  text: string
  /** Full prompt blocks — text block first, image blocks in chip order. */
  blocks: ContentBlock[]
  /** Enqueue time (epoch ms). */
  ts: number
  /**
   * Agent 权威版本（来自广播条目 `version`）——有 version 的行才能走
   * send-now interject（版本校验）。乐观回显行在被广播确认前没有。
   */
  version?: number
  /**
   * 乐观回显：prompt RPC 已发出、等待 agent 广播确认。该行 agent-owned
   * （已在/将在权威队列里）——FE 不得自行发送，等收养广播。
   */
  optimistic?: boolean
  /**
   * RPC 失败（网络 / agent 拒绝 / 竞态 409）：agent 侧没有该行，
   * FE-owned——保留显示供手动重发（双 Enter / [发送现在]），不再自动
   * 投递（legacy 409 自动重发已移除）。行上渲染红色失败徽标（错误原因
   * 见 errorText，作 tooltip），不再向 scrollback 渲染错误行。
   */
  degraded?: boolean
  /**
   * 失败原因（fetch 拒绝文本 / agent 错误 / 409 竞态）——仅 degraded 行
   * 有值，供徽标 tooltip 展示（用户想知道为什么没发出去时可见，主
   * 输出流不被裸错误文本打断）。
   */
  errorText?: string
}

/** Mint a prompt id (UUID when available). Shared with chat.ts send() —
 * 队列行 id 与直接发送的回合 pid 同源（agent 侧 queue_meta 身份）。 */
export function qid(): string {
  return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
    ? crypto.randomUUID()
    : `q_${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

/**
 * 图片块的显示标记（纯显示层，wire 上永不出现——真图走 image ContentBlocks）：
 * 一张 `[image]`，多张按序号区分（`[image 1] [image 2]`），顺序与 blocks
 * 里的图片一致。agent 侧队列正文只由 text blocks 拼成，纯图片 prompt 的
 * 权威 text 因此是空的——没有这些标记，队列行和用户行就只剩一条空行。
 */
export function imageMarkerLabels(blocks: ContentBlock[], count?: number): string[] {
  const n = count ?? imageBlocksOf(blocks).length
  if (n === 0) return []
  return Array.from({ length: n }, (_, i) => (n === 1 ? '[image]' : `[image ${i + 1}]`))
}

/** 队列行展示正文：真正文在前，每张图一个标记在后。 */
export function queueRowText(row: { text: string; blocks: ContentBlock[]; imageCount?: number }): string {
  return [row.text.trim(), imageMarkerLabels(row.blocks, row.imageCount).join(' ')]
    .filter(Boolean)
    .join(' ')
}

/** 用户行展示正文：正文为空但有附图时用标记兜底（不渲染空行）。 */
export function userRowText(text: string, blocks?: ContentBlock[]): string {
  return text.trim() || imageMarkerLabels(blocks ?? []).join(' ')
}

/** 队列行附带的图片（data URI + mime），顺序与 `imageMarkerLabels` 一致。 */
export function queuedImages(
  blocks: ContentBlock[],
): { data: string; mimeType: string }[] {
  const out: { data: string; mimeType: string }[] = []
  for (const b of blocks) {
    if (b.type !== 'image') continue
    const img = b as { type: 'image'; data: string; mimeType: string }
    const src = imageSrc(img.data, img.mimeType)
    if (src) out.push({ data: src, mimeType: img.mimeType || 'image/png' })
  }
  return out
}

/** 只取 blocks 里的图片块（保持原顺序）——编辑弹窗的附图草稿就是它。 */
export function imageBlocksOf(blocks: ContentBlock[]): ContentBlock[] {
  return blocks.filter((b) => b.type === 'image')
}

/**
 * 这组 blocks 是不是 direct-bash prompt（TUI `!` 同款 wire：首块 `_meta.
 * bash_command`，host 据此绕开模型直接执行）。队列出队收养用户行按它判
 * `$` 前缀。
 */
export function isBashBlocks(blocks?: ContentBlock[]): boolean {
  const first = blocks?.[0] as { _meta?: Record<string, unknown> } | undefined
  const cmd = first?._meta?.bash_command
  return typeof cmd === 'string' && cmd !== ''
}

/** 图片块的稳定身份（mime + data），用于比对附图有没有被改过。 */
function imageKeys(blocks: ContentBlock[]): string[] {
  return imageBlocksOf(blocks).map(
    (b) => `${String((b as { mimeType?: unknown }).mimeType ?? '')}|${String((b as { data?: unknown }).data ?? '')}`,
  )
}

/** 两组附图是否逐张相同（按 data + mime 比，不看 text 块）。 */
export function sameImages(a: ContentBlock[], b: ContentBlock[]): boolean {
  const x = imageKeys(a)
  const y = imageKeys(b)
  return x.length === y.length && x.every((k, i) => k === y[i])
}

/**
 * 这条排队消息的附图现在能不能改。
 * - degraded（RPC 失败，agent 从没见过）：能——本端 blocks 就是真身，
 *   手动重发用的就是改后的那份。
 * - Grok 已确认行可删旧重排；Host 托管行只允许改正文，绝不删旧重发。
 * - optimistic（prompt RPC 在飞）：不能——agent 那份随时落地，换图的
 *   remove/prompt 到达顺序没有保证，等它进队再改。
 */
export function canEditQueuedImages(row: QueuedPrompt): boolean {
  return row.degraded === true || (!row.behavior && row.optimistic !== true)
}

/** 附图改动的后果（弹窗里的提示文案按这个说，不含糊）。 */
export function queuedImageEditNote(row: QueuedPrompt): string {
  if (row.behavior && !row.degraded) return '只改正文，原附图由主机保留'
  if (row.optimistic) return '这条正在发送，进队后即可增删附图'
  if (row.degraded) return '附图改动会在手动重发时生效'
  return '改附图会把这条重新排队（移到队尾）'
}

export function queueRowLocked(row: QueuedPrompt): boolean {
  return !!row.behavior && !row.degraded && (row.behavior === 'steer' || !!row.optimistic)
}

/** Max sessions kept in the per-session queue stash (oldest dropped). */
const QUEUE_SESSIONS_MAX = 50

/** 删除行登记的保留上限（最旧的先淘汰）。导出供测试断言边界。 */
export const DELETED_ROWS_MAX = 64

/**
 * 记下用户删除 / 清空的行（id → 行本体）。删除是本地先行、
 * `x.ai/queue/remove` 异步生效：agent 可能已经把该行 pop 进 running 槽位
 * （队首 + 上一回合刚收口），晚到的 remove 即 no-op，消息照常开一个回合。
 * applyQueueChanged 靠这份登记认出竞态（deletedRunning 分支）。Map 保持插入
 * 顺序，超限先丢最旧的登记。
 */
function rememberDeleted(
  prev: Map<string, QueuedPrompt>,
  rows: QueuedPrompt[],
): Map<string, QueuedPrompt> {
  if (rows.length === 0) return prev
  const next = new Map(prev)
  for (const r of rows) next.set(r.id, r)
  while (next.size > DELETED_ROWS_MAX) {
    const oldest = next.keys().next().value
    if (oldest === undefined) break
    next.delete(oldest)
  }
  return next
}

/** 队列正文可能很长，提示条里截断成一行。 */
function clipRowText(text: string, max = 24): string {
  const t = text.replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max)}…` : t
}

/**
 * Best-effort host sync: failures surface via `onError` when the caller
 * cares. 默认静默（显示类操作失败会被下一次广播校正）；破坏性操作
 * （删除/清空）必须传 onError —— 静默失败意味着 agent 侧队列里那条
 * 消息照常执行，用户以为删了实际会发出去。
 */
function syncQueue(
  fn: () => Promise<unknown>,
  opts?: { onError?: (e: unknown) => void },
): void {
  void fn().catch((e) => {
    if (opts?.onError) opts.onError(e)
  })
}

/** 破坏性队列操作同步失败的用户提醒（toast）。 */
function queueSyncToast(prefix: string, e: unknown): void {
  const msg = e instanceof Error ? e.message : String(e)
  pushToast(`${prefix}: ${msg}`)
}

/**
 * 结算「删除晚于出队」竞态：本地已删的行被 agent 收养开跑（remove 没能
 * 赶上）。只提示一次（登记即注销，后续同一回合的广播不再重复），并给出
 * 唯一可行的补救——中止已开跑的回合。
 */
function settleDeletedRunning(id: string, text: string): void {
  const st = usePromptQueue.getState()
  if (!st.deletedRows.has(id)) return
  const deletedRows = new Map(st.deletedRows)
  deletedRows.delete(id)
  usePromptQueue.setState({ deletedRows })
  pushToast(
    `删除未生效：「${clipRowText(text)}」已开始执行，无法撤回（点 [stop] 可中止本回合）`,
  )
}

/**
 * 结算一条在途 prompt 的 RPC 失败（enqueue 的 fire-and-forget 链）：RPC 被
 * 拒（网络失败 / agent 拒绝 / 竞态 409）时行保留为 degraded（FE-owned，
 * 附带失败原因 errorText），用户手动重发；不向 scrollback 渲染错误行（队列
 * 行徽标即提示，主输出流不被打断）。
 *
 * 成功不受理任何清理：POST 受理即返回，行仍在权威队列里，等 queue_changed
 * 确认 / 收养 / 完成广播。过早从显示镜像移除会让后续快照把该行滤掉，
 * queued 闪一下就再也回不来。
 */
function failPromptRow(promptId: string, sessionId: string, errorText: string): void {
  usePromptQueue.setState((s) => {
    const active = s.sessionId === sessionId
    const list = active ? s.queue : s.queues[sessionId]
    if (!list) return s
    const idx = list.findIndex((q) => q.id === promptId)
    if (idx === -1 || !list[idx].optimistic) return s
    const nextList = list.map((q) =>
      q.id === promptId ? { ...q, optimistic: false, degraded: true, errorText } : q,
    )
    return {
      ...(active ? { queue: nextList } : { queues: { ...s.queues, [sessionId]: nextList } }),
    }
  })
}

type PromptQueueState = {
  /**
   * Per-session queue storage (sessionId → its queued prompts). Written
   * whenever the active session changes (switchSession) and read to
   * restore a session's queue when it becomes active again — the queue
   * follows its session WITHOUT depending on host queue_changed
   * broadcasts (not guaranteed on session load). Bounded by
   * QUEUE_SESSIONS_MAX.
   */
  queues: Record<string, QueuedPrompt[]>
  /** The active session's queue — what the queue panel shows and drains. */
  queue: QueuedPrompt[]
  /**
   * Session the active queue belongs to — kept in sync with the chat
   * store's sessionId at enqueue / snapshot / switchSession. Drain paths
   * refuse to send when it no longer matches the active session, so a
   * queued prompt can never be delivered into a different session (TUI
   * parity: the queue is per-session prompt-widget state, never global).
   */
  sessionId?: string
  /** True while a queued prompt is being sent (guards auto-send races). */
  sending: boolean
  /**
   * Ids that left the LOCAL queue for deletion (removeAt / clear /
   * RPC-resolved). A stale `queue_changed` broadcast must never resurrect
   * them; applyQueueChanged drops these rows (TUI
   * retire_optimistic_echo parity: once a row is gone it never reappears
   * in a later broadcast).
   */
  drainedIds: Set<string>
  /**
   * 用户删除/清空过的行（id → 行本体，含正文与 blocks），与 `drainedIds`
   * 同步登记、比它更晚过期。用途见 `rememberDeleted`：认出「本地删了但
   * agent 已经开跑」的竞态，把该行照常收养出用户行并提示删除无效。
   */
  deletedRows: Map<string, QueuedPrompt>
  /**
   * Queue-panel edit mode (TUI PromptMode::EditingQueued): index of the
   * row whose edit dialog is open (QueueEditModal). Enter saves, Esc
   * cancels, Shift+Enter inserts a newline.
   */
  editIndex: number | null
  /** Live draft text of the row being edited. */
  editDraft: string
  /**
   * 编辑中的附图草稿（只有 image blocks）。startEdit 从行本体取初值，
   * QueueEditModal 里增删都写这里；保存时与行本体比对——变了才需要
   * 重新入队（x.ai/queue/edit 只带正文，改不了 agent 侧的图）。
   */
  editImages: ContentBlock[]
  /**
   * Server-authoritative enqueue: 立即 fire-and-forget 发 session/prompt
   * （`_meta.promptId` = 行 id）→ agent 把它插进权威队列；本地插入乐观
   * 回显行。RPC 失败（网络 / agent 拒绝 / 竞态 409）→ 行标记 degraded
   * （FE-owned，保留手动重发）并记录失败原因 errorText（队列行红色
   * 徽标展示）。不再向 scrollback 渲染错误行：主回合输出不因排队消息
   * 的 RPC 失败而被打断。不再向 host 镜像 queueInterject——prompt RPC
   * 本身就是入队。排队消息由 composer 上方的内联队列区展示。
   */
  enqueue: (
    item: Omit<QueuedPrompt, 'id' | 'ts' | 'version' | 'optimistic' | 'degraded' | 'errorText'>,
    sessionId: string,
    /** 指定行 id（= promptId）；重发路径传原 id 复用幂等键，不传则现 mint。 */
    opts?: { promptId?: string; steer?: boolean },
  ) => void
  /** Put an item back at the front of a session's stash (send rejected). */
  requeueFront: (sessionId: string, item: QueuedPrompt) => void
  /**
   * 把一行标成 degraded（FE-owned、agent 从未收到），并记下失败原因。
   * 用于「立即发送 / 插话」这类 fire-and-forget 调用失败：正常靠
   * queue_changed 广播校正，但断链时广播也停了，必须就地留痕。
   */
  markDegraded: (id: string, errorText?: string) => void
  removeAt: (id: string) => void
  clear: () => void
  /**
   * Swap the active queue to `next`'s session: stash the live queue
   * under the session it belongs to (refreshing that map entry — the
   * active session's entry is always rewritten here, so it can never go
   * stale), then restore the target session's queue (empty when
   * unknown). Idempotent: the save runs before the load, so switching to
   * the session already active is a no-op. Called by chat.ts on every
   * sessionId change (subscription) and explicitly at the top of
   * continueSession so the swap happens before any async work.
   */
  switchSession: (next?: string) => void
  setSending: (v: boolean) => void
  /** Enter edit mode for queue row `index` (TUI QueueEvent::EditSelected). */
  startEdit: (index: number) => void
  setEditDraft: (text: string) => void
  /** 编辑弹窗里的附图草稿（整份替换，只留 image blocks）。 */
  setEditImages: (blocks: ContentBlock[]) => void
  /** Enter-save the edited row back into the queue (never blanked). */
  saveEdit: () => void
  /** Esc — discard the draft and leave edit mode. */
  cancelEdit: () => void
  /** TUI SwapUp — move the row one slot earlier. */
  moveUp: (index: number) => void
  /** TUI SwapDown — move the row one slot later. */
  moveDown: (index: number) => void
  /** 拖拽落点：把 from 行挪到 to（含端点，与当前列表下标一致）。 */
  moveTo: (from: number, to: number) => void
}

export const usePromptQueue = create<PromptQueueState>((set, get) => ({
  queues: {},
  queue: [],
  sending: false,
  drainedIds: new Set(),
  deletedRows: new Map(),
  editIndex: null,
  editDraft: '',
  editImages: [],
  enqueue: (item, sessionId, opts) => {
    const promptId = opts?.promptId ?? qid()
    const entry: QueuedPrompt = {
      ...item,
      id: promptId,
      ts: Date.now(),
      optimistic: true,
      ...(runtimeOf(sessionId) === 'pi' ? { behavior: opts?.steer ? 'steer' : 'followUp' } : {}),
    }
    set((s) => {
      if (!opts?.promptId) return { queue: [...s.queue, entry], sessionId }
      // 重发的行可能刚被「立即发送」removeAt 过（drain 登记还在）：沿用
      // 同一 id 重新入队时解除登记，否则后续广播会把这一行过滤掉。
      const drainedIds = new Set(s.drainedIds)
      drainedIds.delete(promptId)
      const deletedRows = new Map(s.deletedRows)
      deletedRows.delete(promptId)
      return { queue: [...s.queue, entry], sessionId, drainedIds, deletedRows }
    })
    // Server-authoritative: prompt RPC 本身就是入队（agent 从
    // `_meta.promptId` 提取 queue_meta 插进 pending_inputs；busy 排队、
    // idle 直接运行）。fire-and-forget：不 await 回合完成。
    //
    // POST 受理即返回 {ok:true}：行保持乐观回显，等 queue_changed 确认
    // （清 optimistic + 补 version）或收养（running_prompt_id）。绝不能
    // 在此处按「已跑完」移除并写入 drainedIds——否则权威快照会被
    // drainedIds 滤掉，UI 上 queued 闪一下就消失，但 agent 侧已经入队。
    //
    // reject（网络 / agent 拒绝 / 409）→ 行标记 degraded，手动重发。
    void transport.prompt(item.blocks, { sessionId, promptId, ...(opts?.steer ? { steer: true } : {}) }).catch((e: unknown) => {
      // 任何失败（网络 / agent 拒绝 / 竞态 409）→ 行标记 degraded
      // （FE-owned，不丢用户意图，手动重发）并记录失败原因（队列
      // 行红色徽标 + tooltip）。不再向 scrollback 渲染错误行。
      failPromptRow(promptId, sessionId, e instanceof Error ? e.message : String(e))
    })
  },
  markDegraded: (id, errorText) => {
    const patch = (list: QueuedPrompt[]) =>
      list.map((q) =>
        q.id === id
          ? { ...q, optimistic: false, degraded: true, ...(errorText ? { errorText } : {}) }
          : q,
      )
    set((s) => ({
      queue: patch(s.queue),
      // 非活跃会话的 stash 镜像也一并标：切回去时不至于看起来还"已发"。
      queues: Object.fromEntries(
        Object.entries(s.queues).map(([sid, list]) => [sid, patch(list)]),
      ),
    }))
  },
  requeueFront: (sessionId, item) => {
    set((s) => {
      const list = s.queues[sessionId] ?? []
      const drainedIds = new Set(s.drainedIds)
      drainedIds.delete(item.id)
      // 行回到镜像：撤销删除登记，否则它开跑时会被误报成「删除未生效」。
      const deletedRows = new Map(s.deletedRows)
      deletedRows.delete(item.id)
      return {
        queues: { ...s.queues, [sessionId]: [item, ...list] },
        queue: s.sessionId === sessionId ? [item, ...s.queue] : s.queue,
        drainedIds,
        deletedRows,
      }
    })
  },
  removeAt: (id) => {
    const s = get()
    // 删除携带本端最后见过的权威版本：agent 侧 remove 按 (id, version)
    // 精确匹配（editable_queue_meta_matches），缺省 = 0 只匹配从未编辑
    // 过的行——编辑过的行（version ≥ 1）不带 expectedVersion 会被 no-op，
    // 行照常执行（「以为删了实际会发出去」）。无 version 的 FE-owned 行
    // （乐观/降级）省略键，与 agent 默认 0 同义。
    const target = s.queue.find((q) => q.id === id)
    if (!target || queueRowLocked(target)) return
    const targetVersion = target.version
    if (target.behavior && !target.degraded) {
      syncQueue(() => transport.queueRemove({ id, expectedVersion: targetVersion }, s.sessionId), {
        onError: (e) => queueSyncToast('删除队列消息失败', e),
      })
      return
    }
    // 被删的正是编辑中的行：编辑锁须随行释放（清 editIndex 前先留证）。
    const editedId =
      s.editIndex != null && s.queue[s.editIndex]?.id === id
        ? s.queue[s.editIndex]?.id
        : undefined
    set((st) => {
      const idx = st.queue.findIndex((q) => q.id === id)
      if (idx === -1) return st
      const row = st.queue[idx]
      const queue = st.queue.filter((q) => q.id !== id)
      let editIndex = st.editIndex
      if (editIndex != null) {
        if (idx === editIndex) editIndex = null // deleted the edited row
        else if (idx < editIndex) editIndex -= 1
        if (editIndex != null && editIndex >= queue.length) editIndex = null
      }
      return {
        queue,
        // 删除即永别：后续广播不得复活该行。
        drainedIds: new Set(st.drainedIds).add(id),
        // 正文留一份：agent 侧 remove 若晚于出队（该行已开跑），
        // applyQueueChanged 用它收养出用户行并提示删除无效。
        deletedRows: rememberDeleted(st.deletedRows, [row]),
        editIndex,
        editDraft: editIndex == null ? '' : st.editDraft,
        editImages: editIndex == null ? [] : st.editImages,
      }
    })
    // 编辑中的行被删除：释放它的编辑锁（TUI combine-hold 语义），否则
    // host 侧队列保持组合、后续新条目被合并。
    if (editedId && !s.queue[s.editIndex ?? -1]?.behavior) {
      syncQueue(() => transport.queueReleaseEdit({ id: editedId }, s.sessionId))
    }
    if (target.behavior && target.degraded) return
    // 删除失败必须提醒：行已从本地镜像移除（drainedIds），但 agent 侧
    // 队列里仍在——回合结束会照常执行，用户以为删了实际会发出去。
    syncQueue(
      () =>
        transport.queueRemove(
          targetVersion != null
            ? { id, expectedVersion: targetVersion }
            : { id },
          s.sessionId,
        ),
      {
        onError: (e) => queueSyncToast('删除队列消息失败（消息仍会发送）', e),
      },
    )
  },
  clear: () => {
    const s = get()
    if (s.queue.some((row) => row.behavior)) {
      if (s.queue.some((row) => row.optimistic)) {
        pushToast('请等消息进队后再清空')
        return
      }
      for (const row of s.queue) if (row.degraded) s.removeAt(row.id)
      syncQueue(() => transport.queueClear(s.sessionId), {
        onError: (e) => queueSyncToast('清空队列失败', e),
      })
      return
    }
    // 清空前留证：队列清空时若编辑锁在飞，须一并释放。
    const editedId = s.editIndex != null ? s.queue[s.editIndex]?.id : undefined
    set((st) => ({
      queue: [],
      editIndex: null,
      editDraft: '',
      editImages: [],
      // Keep the session tag: the departure-time stash in switchSession
      // refreshes this session's map entry with the emptied queue, so a
      // cleared queue must not resurrect from the stale stash.
      sessionId: st.sessionId,
      drainedIds: new Set([...st.drainedIds, ...st.queue.map((q) => q.id)]),
      // 逐行留正文：清空同样可能晚于 agent 出队（队首已在开跑）。
      deletedRows: rememberDeleted(st.deletedRows, st.queue),
    }))
    // 清空时编辑锁在飞 → 释放，防止 host 侧队列永久保持组合。
    if (editedId && !s.queue[s.editIndex ?? -1]?.behavior) {
      syncQueue(() => transport.queueReleaseEdit({ id: editedId }, s.sessionId))
    }
    // 清空失败必须提醒：本地镜像已空，但 agent 侧队列原样保留，
    // 所有消息仍会按序执行。
    syncQueue(() => transport.queueClear(s.sessionId), {
      onError: (e) => queueSyncToast('清空队列失败（消息仍会发送）', e),
    })
  },
  switchSession: (next) => {
    const s = get()
    // 编辑中的行随会话切换被丢弃（editIndex 清空）→ 释放它的编辑锁
    // （TUI combine-hold 语义），否则切走的会话队列在 host 侧永远
    // 保持组合。锁属于离开的会话（s.sessionId）。
    const editedId = s.editIndex != null ? s.queue[s.editIndex]?.id : undefined
    // Stash the live queue under the session it belongs to, then restore
    // the target session's queue (empty when unknown). Save-then-load
    // keeps the call idempotent when next === s.sessionId.
    const queues: Record<string, QueuedPrompt[]> = { ...s.queues }
    if (s.sessionId) queues[s.sessionId] = s.queue
    const queue = next ? queues[next] ?? [] : []
    // Bounded storage: drop the oldest sessions beyond the cap.
    const keys = Object.keys(queues)
    if (keys.length > QUEUE_SESSIONS_MAX) {
      for (const k of keys.slice(0, keys.length - QUEUE_SESSIONS_MAX)) {
        delete queues[k]
      }
    }
    if (editedId && !s.queue[s.editIndex ?? -1]?.behavior) {
      syncQueue(() => transport.queueReleaseEdit({ id: editedId }, s.sessionId))
    }
    set({
      queues,
      queue,
      sessionId: next,
      editIndex: null,
      editDraft: '',
      editImages: [],
      sending: false,
    })
  },
  setSending: (v) => set({ sending: v }),
  startEdit: (index) => {
    const item = get().queue[index]
    if (!item || queueRowLocked(item)) return
    set({ editIndex: index, editDraft: item.text, editImages: imageBlocksOf(item.blocks) })
    if (item.behavior) return
    // 编辑锁（TUI combine-hold 语义）：agent 在编辑期间保持队列组合。
    syncQueue(() => transport.queueHoldEdit({ id: item.id }, get().sessionId))
  },
  setEditDraft: (text) => set({ editDraft: text }),
  setEditImages: (blocks) => set({ editImages: imageBlocksOf(blocks) }),
  saveEdit: () => {
    const { editIndex, editDraft, editImages } = get()
    if (editIndex == null) return
    const row = get().queue[editIndex]
    if (!row) {
      set({ editIndex: null, editDraft: '', editImages: [] })
      return
    }
    const sid = get().sessionId ?? ''
    const id = row.id
    const typed = editDraft.trim()
    // TUI: an empty edit keeps the original row text — a queued prompt
    // must never be blanked by Save (queue_edit.rs).
    const text = typed || row.text
    if (row.behavior && !row.degraded) {
      if (queueRowLocked(row)) return
      set({ editIndex: null, editDraft: '', editImages: [] })
      if (text !== row.text) {
        syncQueue(() => transport.queueEdit({ id, newText: text }, sid), {
          onError: (e) => queueSyncToast('修改队列消息失败', e),
        })
      }
      return
    }
    const oldImages = imageBlocksOf(row.blocks)
    const imagesChanged = !sameImages(oldImages, editImages)
    // 乐观回显行的附图改不动：prompt RPC 还在飞，agent 那份（旧图）随时
    // 落地，此刻换图的 remove/prompt 到达顺序没有保证。草稿丢弃，只留正文。
    const dropImageEdit = imagesChanged && row.optimistic
    const images = dropImageEdit ? oldImages : editImages
    const blocks: ContentBlock[] = [
      textBlockWithMeta(row.blocks[0], text),
      ...images,
    ]
    // degraded 行是 FE-owned：agent 从没见过这个 promptId。编辑后必须换
    // 新 id —— 旧 id 的幂等键可能已被 host 以旧 body 缓存（网络失败但请求
    // 实际受理），沿用旧 id 重发会 409 conflict 且 24h 内发不出去。
    const rekeyed = row.degraded === true && (text !== row.text || imagesChanged)
    const nextId = rekeyed ? qid() : id
    set((s) => {
      const queue = s.queue.map((q, i) =>
        i === editIndex ? { ...q, ...(rekeyed ? { id: nextId } : {}), text, blocks } : q,
      )
      const cleared = { editIndex: null, editDraft: '', editImages: [] }
      if (!rekeyed) return { queue, ...cleared }
      const deletedRows = new Map(s.deletedRows) // 旧 id 退役：摘掉残留的删除登记
      deletedRows.delete(id)
      return { queue, deletedRows, ...cleared }
    })
    if (dropImageEdit) pushToast('这条还在发送中，等它进入队列后再改附图')

    if (imagesChanged && !row.degraded && !row.optimistic) {
      // agent-owned：x.ai/queue/edit 只带正文，改不了 agent 手里的图块。
      // 诚实做法是删掉旧行、用新 blocks 重新入队（新 promptId → 排到队尾；
      // 删除若晚于 agent 出队，removeAt 的登记会照例提示「删除未生效」）。
      syncQueue(() => transport.queueReleaseEdit({ id }, sid))
      get().removeAt(id)
      get().enqueue({ text, blocks }, sid)
      pushToast('附图已更新：这条重新排队到队尾')
      return
    }
    // 本端镜像已在上面重建为 text block + 草稿附图（degraded 行是本端
    // 真身，手动重发用的就是这份 blocks）。
    if (text !== row.text && !row.degraded) {
      syncQueue(() => transport.queueEdit({ id, newText: text }, sid))
    }
    // 编辑锁是在旧 id 上拿的（startEdit 的 hold-edit）：换 id 后仍按旧 id
    // 释放，新 id 从未 hold。
    if (!row.behavior) syncQueue(() => transport.queueReleaseEdit({ id }, sid))
  },
  cancelEdit: () => {
    const s = get()
    const id = s.queue[s.editIndex ?? -1]?.id
    set({ editIndex: null, editDraft: '', editImages: [] })
    if (id && !s.queue[s.editIndex ?? -1]?.behavior) syncQueue(() => transport.queueReleaseEdit({ id }, s.sessionId))
  },
  moveUp: (index) => get().moveTo(index, index - 1),
  moveDown: (index) => get().moveTo(index, index + 1),
  moveTo: (from, to) => {
    const s = get()
    const n = s.queue.length
    if (from === to || from < 0 || to < 0 || from >= n || to >= n) return
    const next = [...s.queue]
    const [item] = next.splice(from, 1)
    next.splice(to, 0, item)
    if (s.queue.some((q) => q.behavior)) {
      if (queueRowLocked(item) || queueRowLocked(s.queue[to]) || s.queue.some((q) => q.optimistic || q.degraded)) return
      syncQueue(() => transport.queueReorder({ ids: next.map((q) => q.id) }, s.sessionId), {
        onError: (e) => queueSyncToast('队列排序失败', e),
      })
      return
    }
    let editIndex = s.editIndex
    if (editIndex != null) {
      if (editIndex === from) editIndex = to
      else if (from < editIndex && to >= editIndex) editIndex -= 1
      else if (from > editIndex && to <= editIndex) editIndex += 1
    }
    set({ queue: next, editIndex })
    syncQueue(() => transport.queueReorder({ ids: next.map((q) => q.id) }, s.sessionId))
  },
}))

/**
 * 收养结果：广播的 running_prompt_id 命中本地镜像中的某行 —— agent 已
 * 把该 prompt pop 进 running 槽位。chat.ts 据此渲染用户行（不再自己发
 * prompt），镜像行由 applyQueueChanged 移除。
 */
export type QueueAdoption = {
  id: string
  text: string
  blocks: ContentBlock[]
  /** 被收养行此前仍是乐观回显（未确认）。 */
  fromOptimistic: boolean
}

/**
 * Apply the agent's authoritative queue snapshot from a `queue_changed`
 * broadcast (chat.ts routes the typed event — and the ext_notification
 * fallback — here). Defensive parse: the params shape is unknown; when no
 * recognizable `queue` array is found the snapshot is skipped (returns
 * null). When parsed, the local queue is REPLACED — ids from the server
 * become authoritative; existing entries keep their image blocks (matched
 * by id), new entries get text-only blocks. Optimistic echo rows are
 * confirmed by the snapshot (optimistic cleared, version kept from the
 * broadcast). Id 未命中时按 text 认领乐观/降级行（host 丢 meta.promptId
 * 时 agent 自造 id 的兜底，避免镜像重复两条）。仍无对上的在途行才
 * re-append（RPC 失败降级：agent 从没见过）。Edit state survives only while
 * the edited row still exists.
 *
 * `sessionId` (the broadcast's emitting session) 标签队列使 drain 保持
 * 会话作用域。非活跃会话的广播（切走期间收到）走 stash 模式：快照写
 * 进该会话的 stash（queues[sid]）保持切回时镜像权威，不渲染收养（用户
 * 行由切回时的历史回放渲染）、不动活跃队列的编辑锁——返回 null。
 *
 * Returns a QueueAdoption when the broadcast carries a `running_prompt_id`
 * that matched a local queue row (the row is removed from the mirror) —
 * chat.ts renders the adopted turn's user row; otherwise null.
 */
export function applyQueueChanged(
  params: unknown,
  sessionId?: string,
): QueueAdoption | null {
  const st = usePromptQueue.getState()
  // 非活跃会话的广播（切走期间 agent 已 pop 队首开跑）：快照仍要喂给
  // 该会话的 stash——否则切回时镜像陈旧，已被收养的行还显示 queued。
  // stash 模式只更新镜像、不渲染收养（切回时用户行由历史回放渲染）。
  const toStash = sessionId != null && st.sessionId !== sessionId
  const prev = toStash ? st.queues[sessionId ?? ''] ?? [] : st.queue
  const { drainedIds } = st
  const parsed = parseQueueSnapshot(params, prev, drainedIds, toStash ? undefined : st.deletedRows)
  if (!parsed) return null
  const { snapshot, adoption, deletedRunning, remoteImages } = parsed
  if (adoption && !adoption.text && remoteImages) {
    adoption.text = imageMarkerLabels([], remoteImages).join(' ')
  }
  if (adoption && deletedRunning) settleDeletedRunning(adoption.id, queueRowText(adoption))

  usePromptQueue.setState((s) => {
    if (toStash) {
      // 非活跃会话：只更新 stash 镜像。快照整体替换（running 行已在
      // 构建时排除、在途行按原逻辑回挂）；仅 running 标记的广播按
      // 收养 id 兜底移除。编辑锁/收养渲染属于活跃队列，这里不碰。
      let list = s.queues[sessionId ?? ''] ?? []
      if (snapshot) list = snapshot
      else if (adoption) list = list.filter((q) => q.id !== adoption.id)
      return { queues: { ...s.queues, [sessionId ?? '']: list } }
    }
    const tagged = sessionId ? { sessionId } : {}
    if (snapshot) {
      // 编辑中的行按 id 在快照里重定位（快照可能重排行）；行没了 →
      // 释放编辑锁。
      if (s.editIndex != null) {
        const editedId = s.queue[s.editIndex]?.id
        if (editedId != null) {
          const newIdx = snapshot.findIndex((q) => q.id === editedId)
          const updated = snapshot[newIdx]
          if (!updated || queueRowLocked(updated) || (updated.behavior && updated.version !== s.queue[s.editIndex].version)) {
            return {
              queue: snapshot,
              editIndex: null,
              editDraft: '',
              editImages: [],
              ...tagged,
            }
          }
          if (newIdx !== s.editIndex) {
            return { queue: snapshot, editIndex: newIdx, ...tagged }
          }
        }
      }
      return { queue: snapshot, ...tagged }
    }
    // 只有 running 标记、没有快照：至少把收养行从镜像移除（编辑中的
    // 行被收养 → 释放编辑锁）。
    if (adoption) {
      const idx = s.queue.findIndex((q) => q.id === adoption.id)
      if (idx === -1) return s
      let editIndex = s.editIndex
      if (editIndex != null) {
        if (idx === editIndex) editIndex = null
        else if (idx < editIndex) editIndex -= 1
      }
      return {
        queue: s.queue.filter((q) => q.id !== adoption.id),
        editIndex,
        editDraft: editIndex == null ? '' : s.editDraft,
        editImages: editIndex == null ? [] : s.editImages,
        ...tagged,
      }
    }
    return s
  })
  return toStash ? null : adoption
}
