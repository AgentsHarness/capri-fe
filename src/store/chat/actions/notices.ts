import type { ChatState, SetState } from '../types'

/**
 * 侧边栏会话「待查看 ✓」完成标记的数据层（`completedNotices`）。
 * 浏览器系统通知统一由 `store/notifications.ts` 按共享设置派发。
 */
export function noticeActions(set: SetState, get: () => ChatState) {
  return {
    clearCompletedNotice: (sessionId) => {
      if (!sessionId) return
      const cur = get().completedNotices
      if (!(sessionId in cur)) return
      const next = { ...cur }
      delete next[sessionId]
      set({ completedNotices: next })
    },

    noteSessionCompleted: (sessionId, _opts?) => {
      const s = get()
      if (!sessionId) return
      // 用户正在看这个会话：完成就在眼前，不写「待查看」记录。否则切到
      // 别的会话后，这一行会凭空冒出完成对勾。
      if (sessionId === s.sessionId) return
      const now = Date.now()
      let next = { ...s.completedNotices, [sessionId]: now }
      // 上限：超 100 个会话时清最旧 50，按时间戳排序防止反复完成的会话被误裁。
      const keys = Object.keys(next)
      if (keys.length > 100) {
        const keep = keys
          .sort((a, b) => next[b] - next[a])
          .slice(0, keys.length - 50)
        const pruned: Record<string, number> = {}
        for (const k of keep) pruned[k] = next[k]
        next = pruned
      }
      set({ completedNotices: next })
    },
  } satisfies Partial<ChatState>
}
