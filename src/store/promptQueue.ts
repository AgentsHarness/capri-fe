import { paneService } from './paneScope'
import { questionTimeout } from './historyPins'
import { canUseImages } from './chat/modelCatalog'
import { create } from 'zustand'
import type { ContentBlock } from '../api/types'
import { imageName, pickedPaths } from '../lib/promptAttachments'
import { imageSrc } from './chat/format'
import { toastFor } from './toast'
import { AgentTurnError } from '../api/transport'
import { queueAccess, queueViewFor, rowActions } from './chat/queueAccess'
import { workspaceScope } from './chat/workspace'
import { parseQueueSnapshot, textBlockWithMeta } from './promptQueueSnapshot'
import { promptTarget, trackPrompt, updateDelivery } from './chat/localPrompts'
import { blocksPromptSummary, recordLocalTurnPrompt } from './notifyFormat'

// Only an authoritative snapshot can confirm an enqueue or mutation.
export type QueuedPrompt = {
  id: string
  /** Only host-managed queues distinguish mutable follow-ups from native steers. */
  behavior?: 'steer' | 'followUp'
  submitted?: boolean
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
  accepted?: boolean
  retrySteer?: boolean
  questionTimeoutSecs?: number
  /** Explicit rejection. Only these drafts may be edited and resubmitted locally. */
  degraded?: boolean
  uncertain?: boolean
  pending?: string
  editable?: boolean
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
export function queuedImages(blocks: ContentBlock[]) {
  const out: { data: string; mimeType: string; name?: string }[] = []
  for (const b of blocks) {
    if (b.type !== 'image') continue
    const img = b as { type: 'image'; data: string; mimeType: string }
    const src = imageSrc(img.data, img.mimeType)
    if (src) out.push({ data: src, mimeType: img.mimeType || 'image/png', name: imageName(b) })
  }
  return out
}

/** Show attachments immediately, including on hosts that never echo images. */
export function promptAttachments(text: string, blocks: ContentBlock[] = []) {
  const filePaths = pickedPaths(blocks)
  const images = queuedImages(blocks).map(image => ({ ...image, pendingEcho: true }))
  return {
    ...(filePaths && { filePaths }),
    ...(images.length && { images, imageOnly: !text.trim() }),
  }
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

// Edits to accepted rows use the existing identity and retain all images.
// Native remove followed by a new prompt could run both versions.
export function canEditQueuedImages(row: QueuedPrompt): boolean {
  return row.degraded === true
}

export function queuedImageEditNote(row: QueuedPrompt): string {
  return row.degraded ? '附图改动会在手动重发时生效' : '只改正文，原附图由主机保留'
}

export function queueRowLocked(row: QueuedPrompt): boolean {
  return !!(row.optimistic || row.uncertain || row.pending || (!row.degraded && (row.behavior === 'steer' || row.submitted)))
}

const QUEUE_SESSIONS_MAX = 50
export const DELETED_ROWS_MAX = 64
const closedEditor = { editIndex: null, editDraft: '', editImages: [], editLock: undefined }

function pruneQueues(queues: Record<string, QueuedPrompt[]>): void {
  const keys = Object.keys(queues)
  for (const k of keys.slice(0, Math.max(0, keys.length - QUEUE_SESSIONS_MAX))) delete queues[k]
}

type EditLock = { id: string; sessionId: string; host?: string; epoch?: number; held: Promise<boolean> }

export type QueueAdoption = {
  id: string
  text: string
  blocks: ContentBlock[]
  fromOptimistic: boolean
}

type PromptQueueState = {
  queues: Record<string, QueuedPrompt[]>
  queue: QueuedPrompt[]
  sessionId?: string
  sending: boolean
  /** A cached row is read-only until this view gets its own snapshot. */
  snapshotReady: boolean
  revision?: number
  steerAvailable: boolean
  snapshotSerial: number
  generation: number
  deletedRows: Map<string, QueuedPrompt>
  editIndex: number | null
  editDraft: string
  editImages: ContentBlock[]
  editLock?: EditLock
  enqueue: (item: Pick<QueuedPrompt, 'text' | 'blocks'>, sessionId: string,
    opts?: { promptId?: string; steer?: boolean; questionTimeoutSecs?: number }) => boolean
  requeueFront: (sessionId: string, item: QueuedPrompt) => void
  removeAt: (id: string, retrying?: boolean) => void
  clear: () => void
  switchSession: (next?: string, reset?: boolean) => void
  setSending: (v: boolean) => void
  startEdit: (index: number) => void
  setEditDraft: (text: string) => void
  setEditImages: (blocks: ContentBlock[]) => void
  saveEdit: () => void
  cancelEdit: () => Promise<void>
  moveUp: (index: number) => void
  moveDown: (index: number) => void
  moveTo: (from: number, to: number) => void
}

export const queueFor = paneService((pane) => {
  const { transport } = pane
  const { queueView } = queueViewFor(pane)
  const { pushToast } = toastFor(pane)

  function currentView(q: PromptQueueState) {
    const scope = workspaceScope(queueView())
    return () => scope === workspaceScope(queueView()) && usePromptQueue.getState().generation === q.generation
  }

  function accessFor(q: PromptQueueState) {
    const state = queueView()
    const access = queueAccess(state, q.steerAvailable)
    if (q.sessionId !== state.sessionId) access.writable = false
    return access
  }

  async function releaseLock(lock?: EditLock) {
    if (!lock) return
    try {
      if (!await lock.held) return
      const s = queueView()
      if (s.workspaceEpoch !== lock.epoch || s.hostId !== lock.host || s.guestIdentity || (s.selectedHostId && s.selectedHostId !== lock.host)) return
      await transport.queueReleaseEdit({ id: lock.id }, lock.sessionId)
    } catch {
      if (queueView().sessionId === lock.sessionId && queueView().hostId === lock.host) pushToast('释放编辑锁未确认，请核对队列')
    }
  }

  function rememberDeleted(prev: Map<string, QueuedPrompt>, rows: QueuedPrompt[]) {
    const next = new Map(prev)
    for (const r of rows) next.set(r.id, r)
    while (next.size > DELETED_ROWS_MAX) {
      const oldest = next.keys().next().value
      if (oldest === undefined) break
      next.delete(oldest)
    }
    return next
  }

  const usePromptQueue = create<PromptQueueState>((set, get) => ({
    queues: {}, queue: [], sending: false, snapshotReady: false, steerAvailable: true,
    generation: 0, snapshotSerial: 0, deletedRows: new Map(), ...closedEditor,
    enqueue: (item, sessionId, opts) => {
      const state = queueView()
      const access = queueAccess(state, get().steerAvailable)
      if (item.blocks.some(block => block.type === 'image') && !canUseImages(state)) {
        pushToast('当前模型不支持图片输入')
        return false
      }
      const steer = opts?.steer ?? access.useSteer
      if (state.sessionId !== sessionId || !access.writable || !(steer ? access.steer : access.followUp)) {
        pushToast('当前会话暂时无法追加消息')
        return false
      }
      if (get().sessionId !== sessionId) get().switchSession(sessionId)
      const promptId = opts?.promptId ?? qid()
      if (get().queue.some(row => row.id === promptId)) return false
      const questionTimeoutSecs = opts?.questionTimeoutSecs ?? questionTimeout()
      const entry: QueuedPrompt = {
        ...item, id: promptId, ts: Date.now(), optimistic: true, questionTimeoutSecs,
        ...(access.hosted ? { behavior: steer ? 'steer' : 'followUp' } : {}),
      }
      const deletedRows = new Map(get().deletedRows)
      deletedRows.delete(promptId)
      set(s => ({ queue: [...s.queue, entry], deletedRows }))
      const current = currentView(get())
      const target = trackPrompt(state, { ...item, promptId, steer, questionTimeoutSecs })
      recordLocalTurnPrompt(state.hostId, sessionId, promptId, blocksPromptSummary(item.blocks, item.text))
      void transport.prompt(item.blocks, {
        sessionId, promptId, questionTimeoutSecs, ...(steer ? { steer: true } : {}),
      }).then(() => {
        updateDelivery(target, promptId, 'accepted')
        // Native writes can be acknowledged before their notification arrives.
        if (current() && get().queue.includes(entry)) {
          set(s => ({ queue: s.queue.map(row => row === entry ? { ...row, accepted: true } : row) }))
          void reconcileQueue()
        }
      }).catch((e: unknown) => {
        updateDelivery(target, promptId, e instanceof AgentTurnError ? e.delivery ?? 'finished' : 'unknown')
        if (!current()) return
        if (!get().queue.includes(entry)) {
          if (e instanceof AgentTurnError && e.delivery !== 'unknown' && !get().queue.some(r => r.id === promptId)) pushToast(`追加消息被拒绝：${e.message}`)
          return
        }
        const unknown = !(e instanceof AgentTurnError) || e.delivery === 'unknown' || e.code === 'idempotency_key_conflict'
        const errorText = e instanceof Error ? e.message : String(e)
        set(s => ({ queue: s.queue.map(q => q === entry
          ? { ...q, optimistic: false, degraded: !unknown, uncertain: unknown, errorText, ...(steer ? { retrySteer: true } : {}) } : q) }))
        if (unknown) void reconcileQueue()
      })
      return true
    },
    requeueFront: (sessionId, item) => {
      if (sessionId !== get().sessionId || get().queue.some(row => row.id === item.id)) return
      const deletedRows = new Map(get().deletedRows)
      deletedRows.delete(item.id)
      set(s => ({ queue: [item, ...s.queue], deletedRows }))
    },
    removeAt: (id, retrying = false) => {
      const s = get()
      const { sessionId } = s
      if (!sessionId) return
      const row = s.queue.find(q => q.id === id)
      if (!row || !rowActions(row, accessFor(s), s.snapshotReady).remove) return
      if (s.editIndex != null && s.queue[s.editIndex] === row) s.cancelEdit()
      if (row.degraded) {
        if (!retrying) updateDelivery(promptTarget(queueView()), id, 'finished')
        set({ queue: s.queue.filter(q => q !== row) })
        return
      }
      set({ deletedRows: rememberDeleted(s.deletedRows, [row]) })
      void mutateQueue('删除队列消息', [row], () => transport.queueRemove({ id, expectedVersion: row.version }, sessionId))
    },
    clear: () => {
      const s = get()
      const { sessionId } = s
      if (!sessionId) return
      const access = accessFor(s)
      if (!access.writable || !access.clear) return
      if (!s.snapshotReady || s.queue.some(row => row.optimistic || row.uncertain || row.pending)) {
        pushToast('正在核对队列，请确认后再清空')
        void reconcileQueue()
        return
      }
      s.cancelEdit()
      const source = promptTarget(queueView())
      for (const row of s.queue) if (row.degraded) updateDelivery(source, row.id, 'finished')
      const queued = s.queue.filter(row => !row.degraded)
      set({ queue: queued, deletedRows: rememberDeleted(s.deletedRows, queued) })
      if (queued.length) void mutateQueue('清空队列', queued, () => transport.queueClear(sessionId))
    },
    switchSession: (next, reset = false) => {
      const s = get()
      if (!reset) releaseLock(s.editLock)
      const queues = reset ? {} as Record<string, QueuedPrompt[]> : { ...s.queues }
      if (!reset && s.sessionId) {
        if (s.queue.length > 0) {
          Object.defineProperty(queues, s.sessionId, { value: s.queue, enumerable: true, configurable: true })
        } else {
          delete queues[s.sessionId]
        }
      }
      const queue = next && Object.hasOwn(queues, next) ? queues[next].map(row =>
        row.pending ? { ...row, pending: undefined } : row) : []
      pruneQueues(queues)
      set({
        queues, queue, sessionId: next, sending: false, ...closedEditor,
        snapshotReady: false, revision: undefined, steerAvailable: true,
        generation: s.generation + 1, deletedRows: new Map(),
      })
    },
    setSending: sending => set({ sending }),
    startEdit: (index) => {
      const s = get()
      const item = s.queue[index]
      if (!item || s.editIndex != null) return
      const actions = rowActions(item, accessFor(s), s.snapshotReady)
      if (!actions.edit) return
      const current = currentView(s)
      const editLock = actions.lock && s.sessionId ? {
        id: item.id, sessionId: s.sessionId, host: queueView().hostId, epoch: queueView().workspaceEpoch,
        held: transport.queueHoldEdit({ id: item.id }, s.sessionId).then(() => true, e => {
          if (current()) {
            pushToast(`编辑锁未确认，请核对队列。${String(e)}`)
            if (get().editLock === editLock) set(closedEditor)
          }
          return false
        }),
      } : undefined
      set({ editIndex: index, editDraft: item.text, editImages: imageBlocksOf(item.blocks), editLock })
    },
    setEditDraft: editDraft => set({ editDraft }),
    setEditImages: blocks => set({ editImages: imageBlocksOf(blocks) }),
    saveEdit: () => {
      const s = get()
      const { sessionId } = s
      if (!sessionId) return
      const row = s.queue[s.editIndex ?? -1]
      if (!row || !rowActions(row, accessFor(s), s.snapshotReady).edit) return s.cancelEdit()
      const text = s.editDraft.trim() || row.text
      set(closedEditor)
      if (row.degraded) {
        if (text === row.text && sameImages(row.blocks, s.editImages)) return
        updateDelivery(promptTarget(queueView()), row.id, 'finished')
        const blocks = [textBlockWithMeta(row.blocks.find(b => b.type === 'text'), text), ...s.editImages]
        const deletedRows = new Map(s.deletedRows)
        deletedRows.delete(row.id)
        set({ queue: s.queue.map(q => q === row ? { ...row, id: qid(), text, blocks } : q), deletedRows })
        return
      }
      if (text === row.text) return releaseLock(s.editLock)
      const current = currentView(s)
      const edit = async () => {
        if (s.editLock && !await s.editLock.held) {
          if (current()) set(q => ({ queue: q.queue.map(r => r.id === row.id ? { ...r, pending: undefined } : r) }))
          return
        }
        if (!current() || !get().queue.some(r => r.id === row.id && r.version === row.version)) return
        await transport.queueEdit({ id: row.id, newText: text, expectedVersion: row.version }, sessionId)
      }
      void mutateQueue('修改队列消息', [row], edit).finally(() => releaseLock(s.editLock))
    },
    cancelEdit: () => {
      const lock = get().editLock
      set(closedEditor)
      return releaseLock(lock)
    },
    moveUp: index => get().moveTo(index, index - 1),
    moveDown: index => get().moveTo(index, index + 1),
    moveTo: (from, to) => {
      const s = get()
      const { sessionId } = s
      if (!sessionId) return
      if (from === to || !s.queue[from] || !s.queue[to] || s.queue.some(q => q.optimistic || q.degraded || q.uncertain || q.pending)) return
      const access = accessFor(s)
      if (![from, to].every(i => rowActions(s.queue[i], access, s.snapshotReady).reorder)) return
      const next = [...s.queue]
      const [item] = next.splice(from, 1)
      next.splice(to, 0, item)
      void mutateQueue('队列排序', s.queue, () => transport.queueReorder({ ids: next.map(q => q.id) }, sessionId))
    },
  }))

  // Keep the original rows visible until the owner confirms the change. A
  // successful native write alone says nothing about its eventual effect.
  async function mutateQueue(label: string, rows: QueuedPrompt[], write: () => Promise<void>) {
    const s = usePromptQueue.getState()
    const current = currentView(s)
    const pending = new Set(rows.map(row => row.id))
    usePromptQueue.setState({ queue: s.queue.map(q => pending.has(q.id) ? { ...q, pending: label } : q) })
    try {
      await write()
    } catch (e) {
      if (!current()) return
      const msg = e instanceof Error ? e.message : String(e)
      const stillPending = usePromptQueue.getState().queue.some(row => pending.has(row.id) && row.pending === label)
      const status = (e as { httpStatus?: number })?.httpStatus
      const code = (e as { code?: unknown })?.code
      const rejected = status && status < 500 && status !== 408 && !(typeof code === 'string' && code.startsWith('idempotency_'))
      if (rejected || stillPending) pushToast(`${label}失败或结果待确认：${msg}`)
      if (rejected) {
        usePromptQueue.setState(q => {
          const deletedRows = new Map(q.deletedRows)
          for (const id of pending) deletedRows.delete(id)
          return { deletedRows, queue: q.queue.map(row => pending.has(row.id) && row.pending === label ? { ...row, pending: undefined } : row) }
        })
      }
    }
    if (current() && usePromptQueue.getState().snapshotSerial === s.snapshotSerial) void reconcileQueue()
  }

  let notifyAdoption: ((row: QueueAdoption) => void) | undefined
  function registerQueueAdoption(fn: typeof notifyAdoption) { notifyAdoption = fn }

  async function reconcileQueue(historyLoaded = false) {
    const q = usePromptQueue.getState()
    const state = queueView()
    if (!state.sessionId || q.sessionId !== state.sessionId || !queueAccess(state).read) return
    const current = currentView(q)
    try {
      const result = await transport.queueStatus(state.sessionId, state.cwd ?? '')
      if (!current() || q.snapshotSerial !== usePromptQueue.getState().snapshotSerial) return
      if (result?.queue === null) {
        usePromptQueue.setState({ snapshotReady: false })
      } else if (result?.queue) {
        const adopted = applyQueueChanged(result.queue, state.sessionId)
        if (adopted && !historyLoaded) notifyAdoption?.(adopted)
      }
    } catch {
      // A failed read cannot settle a pending write. Live delivery or the next
      // reconnect still owns reconciliation.
      return false
    }
  }

  function applyQueueChanged(params: unknown, sessionId?: string): QueueAdoption | null {
    const s = usePromptQueue.getState()
    const target = sessionId ?? s.sessionId
    const data = params as { sessionId?: string } | null
    if (data?.sessionId && data.sessionId !== target) return null
    const toStash = target != null && s.sessionId !== target
    const prev = toStash ? Object.hasOwn(s.queues, target) ? s.queues[target] : [] : s.queue
    const parsed = parseQueueSnapshot(params, prev)
    if (!parsed) return null
    const { snapshot, adoption, remoteImages, revision, steer } = parsed
    if (toStash) {
      const list = snapshot ?? prev.filter(row => row.id !== adoption?.id)
      const queues = { ...s.queues }
      if (list.length === 0) {
        if (!Object.hasOwn(queues, target)) return null
        delete queues[target]
      } else {
        Object.defineProperty(queues, target, { value: list, enumerable: true, configurable: true })
        pruneQueues(queues)
      }
      usePromptQueue.setState({ queues })
      return null
    }
    if (s.revision != null && (revision == null || revision <= s.revision)) return null
    const source = promptTarget(queueView())
    if (source && source.sessionId === target) {
      if (parsed.runningId) updateDelivery(source, parsed.runningId, 'running')
      for (const row of snapshot ?? []) {
        if (!row.optimistic && !row.degraded && !row.uncertain) updateDelivery(source, row.id, 'queued')
      }
      const settled = (params as { settledPromptIds?: unknown }).settledPromptIds
      if (Array.isArray(settled)) {
        for (const id of settled) if (typeof id === 'string') updateDelivery(source, id, 'finished')
      }
    }
    if (adoption && !adoption.text && remoteImages) adoption.text = imageMarkerLabels([], remoteImages).join(' ')
    if (adoption && s.deletedRows.has(adoption.id)) {
      pushToast(`删除未生效：「${queueRowText(adoption).slice(0, 24)}」已开始执行`)
    }
    const queue = snapshot ?? prev.filter(row => row.id !== adoption?.id)
    const deletedRows = new Map([...s.deletedRows].filter(([id]) => queue.some(row => row.id === id)))
    const edited = s.queue[s.editIndex ?? -1]
    const editIndex = edited ? queue.findIndex(q => q.id === edited.id) : -1
    const updated = queue[editIndex]
    const close = edited && (!updated || updated.version !== edited.version || updated.text !== edited.text || updated.behavior !== edited.behavior)
    if (close) releaseLock(s.editLock)
    usePromptQueue.setState({
      queue, deletedRows, revision: revision ?? s.revision, snapshotSerial: s.snapshotSerial + 1,
      snapshotReady: !!snapshot || s.snapshotReady, steerAvailable: steer,
      ...(close ? closedEditor : { editIndex: editIndex === -1 ? null : editIndex }),
    })
    return adoption
  }

  return { usePromptQueue, mutateQueue, registerQueueAdoption, reconcileQueue, applyQueueChanged }
})

export const { usePromptQueue, mutateQueue, registerQueueAdoption, reconcileQueue, applyQueueChanged } = queueFor()
