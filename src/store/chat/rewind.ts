import { transport } from '../../api/client'
import { commandAccess } from './commandAccess'
import { INITIAL_TURNS } from './historyPage'
import { noteHistoryProjection } from './historyFill'
import { loadHistoryWithTaskProbe } from './loadHistory'
import type { ChatState, SetState } from './types'
import { workspaceScope } from './workspace'

// Live and partial rows may have no native coordinate. Only trim a known
// boundary, otherwise wait for the provider's authoritative replay.
function truncateEntriesTo(target: number, set: SetState, get: () => ChatState) {
  const s = get()
  const start = s.historyPromptStarts?.[target]
  if (start == null) return
  const cut = s.entries.findIndex(row => row.msgSeq != null && row.msgSeq >= start)
  if (cut < 0) return
  set({ entries: s.entries.slice(0, cut), selectedId: null, openAssistantId: undefined,
    openThoughtId: undefined, lastCompletedTurn: undefined })
}

/** 对齐轮询窗口：最多 4 次探测（0/250/500/750ms），总计约 1.5s。 */
const REWIND_ALIGN_MAX_ATTEMPTS = 4
const REWIND_ALIGN_BACKOFF_MS = 250

/**
 * 等待 host 的 session-updates 视图反映回退截断。host 本地视图按
 * updates.jsonl 里的 rewind_marker 截断死分支，而标记由 agent 异步落盘
 * （persist_xai_update_only 只入队不等待）——RPC 返回时可能尚未写入。
 * 截断成立 ⟺ 存活计数用户轮数（promptStarts.length）≤ target；页面本身
 * 取最新一轮（与 loadHistory 同参数），promptStarts 恒为全量存活列表。
 * 无 promptStarts（旧 agent / offset 页）无法验证 → 视为已对齐，恢复老
 * 行为直接重载。探测失败（网络瞬断）不阻塞，继续下一轮，最终由调用方
 * 收口。返回 false = 重试窗口内仍未对齐，调用方保留本地截断视图。
 */
async function waitRewindAligned(
  sessionId: string,
  cwd: string,
  target: number | undefined,
  get: () => ChatState,
): Promise<boolean> {
  const scope = workspaceScope(get())
  if (target == null) return true
  for (let attempt = 0; attempt < REWIND_ALIGN_MAX_ATTEMPTS; attempt++) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, REWIND_ALIGN_BACKOFF_MS * attempt))
    }
    if (workspaceScope(get()) !== scope) return false
    try {
      // 探针只要 promptStarts（回合起点索引），恒传 detail=meta：与 lite
      // 开关无关——没有工具正文可拉，整页 updates 是纯浪费。旧 host 不认识
      // 该档 → 回 full 页 + 不回 projected，顺手把这个 host 标记为不支持
      // 投影（lite 就此停用）。
      const page = await transport.loadSessionHistory(sessionId, cwd, {
        turnIndex: INITIAL_TURNS,
        detail: 'meta',
      })
      if (workspaceScope(get()) !== scope) return false
      noteHistoryProjection(get, true, page)
      const ps = page.promptStarts
      if (ps == null || ps.length <= target) return true
    } catch {
      // 探针失败：继续下一轮（最后一次失败由调用方按未对齐收口）。
    }
  }
  return false
}

export async function applyConversationRewind(target: number | undefined, set: SetState, get: () => ChatState, fromBroadcast = false) {
  const { sessionId, cwd, scheduledTasks } = get()
  if (!sessionId || !cwd) return
  const scope = workspaceScope(get())
  // A delayed broadcast can describe an older branch, or an operation a
  // legacy provider declined. Only an acknowledged local write can trim early.
  if (!fromBroadcast && target != null) truncateEntriesTo(target, set, get)
  const aligned = await waitRewindAligned(sessionId, cwd, target, get)
  if (workspaceScope(get()) !== scope) return
  if (!aligned) {
    if (!fromBroadcast) set({ statusText: '对话已回退，历史刷新未就绪，请稍后重新打开会话' })
    return
  }
  if (fromBroadcast && (get().historyLoading || get().historyLoadingMore || get().conn === 'busy' || get().historyWriteScope === scope)) return
  if (commandAccess(get()).extensions) await loadHistoryWithTaskProbe(get, sessionId, cwd)
  else await get().loadHistory(sessionId, cwd)
  if (workspaceScope(get()) !== scope) return
  if (scheduledTasks.length) set({ scheduledTasks })
  void get().refreshSessionStats?.('correct')
}
