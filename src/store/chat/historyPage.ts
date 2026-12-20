import type { ScrollEntry } from '../../api/types'
import { commandResult } from './commandTasks'
import { envelopeMsgSeq } from './envelopeParse'
import { isTurnEndLine } from '../../scrollback/entryState'
// ── history envelope replay ───────────────────────────────────────
//
// A stored update is the JSONL envelope {timestamp, method, params} with
// params = {sessionId, update}. Mirrors the host's session/update mapping.

/** Updates per history page; older pages load on scroll-up. */
export const HISTORY_PAGE_SIZE = 100

/**
 * 自适应分页的最大翻倍步数：页大小 = HISTORY_PAGE_SIZE << min(chained,
 * MAX_PAGE_DOUBLE_STEPS)，即 100 → 200 → 400 → 800 → 1600 封顶。
 */
export const MAX_PAGE_DOUBLE_STEPS = 4

/**
 * 单次历史加载的自动翻页上限（累计条数）：loadHistory 找首条 user 消息、
 * loadMoreHistory 连续零 user 页自动续翻共用——防止纯工具归档（全会话
 * 无 user 消息）无限翻页。页大小自适应翻倍时按累计条数封顶（等效原
 * 30 页 × 100 条），而不是按页数。
 */
export const MAX_AUTO_FETCH_ENTRIES = 3000

/**
 * loadHistory 首页按「回合」拉取（turnIndex）的参数：始终只拉最后
 * INITIAL_TURNS=1 个 user 回合（不设 limit，避免截断超长回合尾部）。
 * 上一条由用户上滑 loadMoreHistory 按需加载；sticky 在 user 划出视口后
 * 钉当前轮，加载完上一轮后钉新轮。
 */
export const INITIAL_TURNS = 1
/**
 * loadMoreHistory 按轮次窗口的单请求上限。超过则 previousTurnWindow 返回
 * null，退化为按条数 offset 分页 + 自动续翻到上一条 user。
 * 首页 loadHistory 不再使用此上限（见上方）。
 */
export const INITIAL_TURN_LIMIT = 2000

/**
 * 自适应分页页大小：基础 HISTORY_PAGE_SIZE 起步，每次续翻翻倍，封顶
 * HISTORY_PAGE_SIZE << MAX_PAGE_DOUBLE_STEPS。分页目标固定为「加载到
 * 上一条 user 消息为止」——短工具流段一两页即停，长工具流段也只需
 * 少数几次请求（而不是固定 100 条一页地多次续翻）。
 */
export function adaptivePageSize(chained: number): number {
  return HISTORY_PAGE_SIZE << Math.min(chained, MAX_PAGE_DOUBLE_STEPS)
}

/**
 * 分页「还有更早」判定：优先用宿主 totalCount（total > loaded）；totalCount
 * 缺失/为 0 时回退到「整页拉满」（fetched >= 页大小）。否则宿主一旦省略
 * totalCount，hasMore 恒为 false → 按钮不出现、上滑无反应，用户看到的就是
 * 「没有滚动条、点击加载无效」。
 */
export function historyHasMorePage(
  total: number | undefined,
  loaded: number,
  fetched: number,
  pageSize = HISTORY_PAGE_SIZE,
): boolean {
  if (fetched <= 0) return false
  if (total != null && total > 0) return total > loaded
  // 无 totalCount 时回退「整页拉满」判定：必须与本次请求的页大小比较
  // （页大小自适应翻倍后不再固定 HISTORY_PAGE_SIZE）。
  return fetched >= pageSize
}

/**
 * 按轮次分页：取「最老已加载轮次的前一轮」在 live timeline 上的绝对
 * 窗口 [promptStarts[k-1], min(promptStarts[k], loadedStart)）。
 *
 * **必须用绝对 offset**（正数行号），禁止 `start - total` 负 offset：
 * live 追加会抬高 totalCount，负 offset 换算出的窗口整体前移，与已加载
 * 区重叠 → 同一轮条目重复 prepend。绝对 offset 在 append-only 下稳定。
 *
 * `loadedStart`：当前已加载区最老行（钳制 end，防止与已加载区交叉）。
 *
 * 返回 null（调用方退化为按条数绝对 offset 分页）：
 * - promptStarts 缺失 / k 越界 / 无更早轮次；
 * - 窗口为空或超过单请求上限（超长回合 → 按条数分页 + 续翻到上一条 user）。
 */
export function previousTurnWindow(
  promptStarts: number[] | undefined,
  k: number,
  loadedStart: number,
): { offset: number; limit: number } | null {
  if (!promptStarts || promptStarts.length === 0) return null
  if (k <= 0 || k >= promptStarts.length) return null
  if (loadedStart <= 0) return null
  const start = promptStarts[k - 1]
  // 钳到已加载起点：正常 turn 边界 end === loadedStart；offset 兜底半轮后
  // loadedStart 落在回合中间时，只取 [start, loadedStart) 尚未加载的前缀。
  const end = Math.min(promptStarts[k], loadedStart)
  const limit = end - start
  if (limit <= 0 || limit > INITIAL_TURN_LIMIT) return null
  return { offset: start, limit }
}

/**
 * offset 兜底路径上，把旧 promptStarts[oldIdx] 的边界行号映射到刷新后的
 * promptStarts 下标（live 新回合 append 时数组变长，行号不变）。找不到则
 * 保留 oldIdx（钳到新数组范围）。
 */
export function remapTurnIdx(
  oldStarts: number[] | undefined,
  oldIdx: number,
  newStarts: number[] | undefined,
): number {
  if (!newStarts || newStarts.length === 0) return oldIdx
  const boundary = oldStarts?.[oldIdx]
  if (boundary != null) {
    const i = newStarts.indexOf(boundary)
    if (i >= 0) return i
  }
  return Math.min(oldIdx, newStarts.length - 1)
}

export function countUserMessages(entries: ScrollEntry[]): number {
  let n = 0
  for (const e of entries) if (e.kind === 'user') n++
  return n
}

/**
 * 回放条目按 msgSeq 稳定排序：全部条目都带 msgSeq 时返回排序副本，否则
 * 原数组返回（任一端缺 msgSeq → 完全保持现有行为，不排序）。
 */
export function sortEntriesByMsgSeq<T extends ScrollEntry>(entries: T[]): T[] {
  for (const e of entries) if (e.msgSeq == null) return entries
  return [...entries].sort((a, b) => a.msgSeq! - b.msgSeq!)
}

export function foldTaskRows(entries: ScrollEntry[], liveIndex: Record<string, string>): ScrollEntry[] {
  const positions = new Map<string, number>()
  const commands = new Map<string, number>()
  const merged = new Set<string>()
  const rows: ScrollEntry[] = []
  let turnStart = 0
  for (const entry of entries) {
    if (entry.kind === 'user' || isTurnEndLine(entry)) turnStart = rows.length + 1
    if (entry.kind === 'tool' && entry.toolCallId && entry.raw?.runtimeId === 'codex') {
      commands.set(entry.toolCallId, rows.length)
      if (entry.backgroundTaskId) merged.add(entry.backgroundTaskId)
    }
    if (entry.kind !== 'bg_task' || !entry.taskId) {
      rows.push(entry)
      continue
    }
    const position = positions.get(entry.taskId) ?? rows.length
    if (position === rows.length) {
      positions.set(entry.taskId, rows.length)
      rows.push(entry)
    } else {
      const first = rows[position]
      if (first.kind !== 'bg_task') continue
      rows[position] = combineTaskRows(first, entry, liveIndex[entry.taskId])
    }
    const task = rows[position]
    if (task.kind !== 'bg_task' || !task.toolCallId || entry.status === 'started') continue
    const index = commands.get(task.toolCallId)
    if (position < turnStart || (index != null && index < turnStart)) {
      rows[position] = { ...task, crossedTurn: true }
      continue
    }
    if (index == null) continue
    const result = commandResult(rows[index], task)
    if (result) {
      rows[index] = result
      merged.add(entry.taskId)
    }
  }
  if (merged.size) return rows.filter(row => row.kind !== 'bg_task' || !row.taskId || !merged.has(row.taskId))
  return rows.length === entries.length ? entries : rows
}

type TaskRow = Extract<ScrollEntry, { kind: 'bg_task' }>

function combineTaskRows(first: TaskRow, entry: TaskRow, liveId?: string): TaskRow {
  const status = first.status === 'failed' || entry.status === 'started' ? first.status : entry.status
  return {
    ...first,
    id: first.id === liveId ? first.id : entry.id,
    toolCallId: first.toolCallId ?? entry.toolCallId,
    crossedTurn: first.crossedTurn || entry.crossedTurn,
    status,
    running: status === 'started' && !!(first.running || entry.running),
    finishedAt: entry.status === 'started' ? first.finishedAt : entry.finishedAt,
    title: first.title === 'Task' ? entry.title : first.title,
    command: entry.command ?? first.command,
    isMonitor: first.isMonitor || entry.isMonitor,
    detail: entry.detail ?? first.detail,
    outputFile: entry.outputFile ?? first.outputFile,
    output: (first.output?.length ?? 0) > (entry.output?.length ?? 0) ? first.output : entry.output,
  }
}

/**
 * 把标了 `hoistBeforeAnswerId` 的思考块搬到那条回答之前。
 *
 * 同一生成流里 agent 可能先发完回答、再补最后一段推理，到达序即「回答
 * 在上、推理在下」。live 侧插入时就放在前面（events/userStream.ts），但
 * 回放按 msgSeq 升序重排 = 回到到达序，所以组装尾部再按标记搬一次，刷新
 * 后顺序与直播一致。无标记时原样返回同一引用。
 */
export function applyThoughtHoist<T extends ScrollEntry>(entries: T[]): T[] {
  if (!entries.some((e) => e.kind === 'thought' && e.hoistBeforeAnswerId)) {
    return entries
  }
  const out = [...entries]
  for (;;) {
    let moved = false
    for (let i = 0; i < out.length; i++) {
      const e = out[i]!
      if (e.kind !== 'thought' || !e.hoistBeforeAnswerId) continue
      // 目标回答已不在本页（分页边界）或思考已在它之前 → 无需搬动。
      const target = out.findIndex((x) => x.id === e.hoistBeforeAnswerId)
      if (target === -1 || target > i) continue
      out.splice(i, 1)
      out.splice(target, 0, e)
      moved = true
      break
    }
    if (!moved) break
  }
  return out
}

/**
 * 旧页（older，前插）与已加载区（newer）按 msgSeq 归并：两侧各自有序
 * （页内按回放序），两指针稳定归并，等值取前页。
 *
 * 少数条目缺 msgSeq 时不再整段放弃归并（旧实现返回 null → 旧页整段拼在
 * 新页前，跨页的工具调用会出现「结果排在调用上面」）：缺号的行按邻居
 * 推断位置 —— 页内已有序号的行保持原序，缺号行跟随它前面那条已编号的
 * 行（页首缺号则跟随后一条）。两侧都完全没有序号（旧 host / 透传路径）
 * 才返回 null，交由调用方按「旧页在前」拼接。
 */
export function mergeEntriesByMsgSeq<T extends ScrollEntry>(
  older: T[],
  newer: T[],
): T[] | null {
  // 空页是合法的「没有更早内容」，归并成空数组（既有调用方按数组处理）。
  if (older.length === 0 && newer.length === 0) return []
  if (!older.some((e) => e.msgSeq != null) && !newer.some((e) => e.msgSeq != null)) {
    return null
  }
  const out: T[] = []
  let i = 0
  let j = 0
  while (i < older.length && j < newer.length) {
    if (seqAt(older, i) <= seqAt(newer, j)) out.push(older[i++])
    else out.push(newer[j++])
  }
  while (i < older.length) out.push(older[i++])
  while (j < newer.length) out.push(newer[j++])
  return out
}

/**
 * 条目在归并时的排序键。缺 msgSeq 的行继承「前一条已编号行的序号」，
 * 从而紧跟在它原本的位置（页首缺号时用后一条，退到该页最前）。
 *
 * 整个列表都没有序号（旧 host / 透传路径）：这页无法定位，按「它就是
 * 最早的一段」处理，返回 -Infinity 让整页排在另一侧之前 —— 这正是旧
 * 实现「旧页整段在前」的回退语义。
 */
function seqAt<T extends ScrollEntry>(list: T[], idx: number): number {
  const direct = list[idx]?.msgSeq
  if (direct != null) return direct
  for (let k = idx - 1; k >= 0; k--) {
    const v = list[k]?.msgSeq
    if (v != null) return v
  }
  for (let k = idx + 1; k < list.length; k++) {
    const v = list[k]?.msgSeq
    if (v != null) return v
  }
  return Number.NEGATIVE_INFINITY
}

/**
 * 页内 msgSeq 连续性自检（loadHistory 专用）：页来自 turnIndex 切片，
 * msgSeq 会话内密集，正常必须连续。返回断裂描述；null = 连续 / 纯旧页
 * （全部信封不带 msgSeq 的回退路径不检测）。
 */
export function findMsgSeqGap(updates: unknown[]): string | null {
  let expected: number | undefined
  for (let i = 0; i < updates.length; i++) {
    const seq = envelopeMsgSeq(updates[i])
    if (seq == null) {
      if (expected != null) return `第 ${i} 条缺失 msgSeq`
      continue
    }
    if (expected == null) {
      expected = seq
      continue
    }
    if (seq !== expected + 1) {
      return `第 ${i} 条 msgSeq=${seq}，期望 ${expected + 1}`
    }
    expected = seq
  }
  return null
}
