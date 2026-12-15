import { currentExtension, sessionExtension } from '../extensions'
import { commandAccess } from '../commandAccess'
import { transport } from '../../../api/client'
import type { ChatState, SetState } from '../types'
import type { MemoryListing } from '../../../lib/memory'
import { memoryDreamOutcome } from '../../../lib/memory'
import { useUiStore } from '../../ui'
import { formatTurnDuration } from '../format'
import { appendEntry } from '../entries'

/** Composer status while /dream runs (TUI AgentCommand::MemoryDream label). */
const DREAM_STATUS = 'Consolidating memory…'

/** Settings the modal reads without a round trip when a rail fails. */
function sessionOf(get: () => ChatState): string | undefined {
  return get().sessionId
}

/**
 * Memory modal service actions (TUI /memory). The modal's own UI state
 * (selection, filter, pending confirm) lives in the component; the store
 * keeps the listing, its load status and the last action notice so a
 * reopened modal paints immediately.
 */
export function memoryActions(set: SetState, get: () => ChatState) {
  const applyListing = (listing: MemoryListing) => {
    set({ memoryListing: listing, memoryStatus: 'ready', memoryError: undefined })
  }

  return {
    openMemory: () => {
      // The modal owns the refresh (it re-reads x.ai/memory/list on every open
      // and keeps the cached listing painted meanwhile), so opening does not
      // need to know whether a load is wanted.
      if (!sessionExtension(get(), 'grok.memory')) return
      set({ memoryNotice: undefined })
      useUiStore.getState().openOverlay({ kind: 'memory' })
    },

    /** Reload the listing via x.ai/memory/list (modal open / refresh button). */
    refreshMemory: async () => {
      const state = get()
      if (!state.sessionId || !sessionExtension(state, 'grok.memory')) return
      const current = currentExtension(get, 'grok.memory')
      set({ memoryStatus: get().memoryListing ? 'ready' : 'loading' })
      try {
        const listing = await transport.providers.grok.memoryList(state.sessionId)
        if (current()) applyListing(listing)
      } catch (e) {
        if (!current()) return
        const msg = e instanceof Error ? e.message : String(e)
        set({
          memoryStatus: 'error',
          memoryError: /暂无活动会话/.test(msg)
            ? '暂无活动会话 —— 先开始或恢复一个会话，再看记忆。'
            : `读取记忆列表失败: ${msg}`,
        })
      }
    },

    /**
     * Flip memory for the session (TUI `t` in the modal). The agent's reply is
     * authoritative: it carries the resulting state and a fresh listing, so a
     * refusal reverts the optimistic flip instead of lying about it.
     */
    memoryToggle: async (enabled: boolean) => {
      const current = currentExtension(get, 'grok.memory', true)
      const sessionId = sessionExtension(get(), 'grok.memory', true) ? sessionOf(get) : undefined
      if (!sessionId) {
        set({ memoryNotice: { text: '无活动会话，无法切换记忆开关', error: true } })
        return
      }
      const previous = get().memoryListing
      if (previous) set({ memoryListing: { ...previous, enabled } })
      try {
        const res = await transport.providers.grok.memoryToggle(sessionId, enabled)
        if (!current()) return
        const refused = res.enabled !== enabled
        if (res.listing) applyListing(res.listing)
        else if (previous) {
          set({
            memoryListing: {
              ...previous,
              enabled: res.enabled,
              disabledReason: res.enabled ? undefined : res.disabledReason,
            },
          })
        }
        set({ memoryNotice: { text: res.message, error: refused } })
      } catch (e) {
        if (!current()) return
        if (previous) set({ memoryListing: previous })
        void get().refreshMemory()
        const msg = e instanceof Error ? e.message : String(e)
        set({ memoryNotice: { text: `切换记忆失败: ${msg}`, error: true } })
      }
    },

    /**
     * Run memory consolidation now (TUI /dream → x.ai/memory/dream). The
     * start marker goes up before the request and the outcome line is built
     * from the reply (MemoryDreamResponse.summary), like the pager renders
     * its command RPC. The wire's memory_dream_* notifications also cover
     * automatic Dream and render nothing.
     */
    memoryDream: async () => {
      const state = get()
      const { sessionId } = state
      if (!sessionId) {
        appendEntry(set, { kind: 'error', text: '记忆整合失败: 无活动会话' })
        return
      }
      if (!commandAccess(state).idle || !sessionExtension(state, 'grok.memory', true)) return
      const current = currentExtension(get, 'grok.memory', true)
      const prevStatus = state.statusText ?? ''
      appendEntry(set, { kind: 'session_event', text: '正在整合记忆…' })
      set({
        statusText: DREAM_STATUS,
        memoryCommandPending: {
          sessionId,
          label: DREAM_STATUS,
          startedAt: Date.now(),
        },
      })
      const startedAt = Date.now()
      try {
        const { summary, succeeded } = memoryDreamOutcome(
          await transport.providers.grok.memoryDream(sessionId),
        )
        // 会话在命令期间被切走：结果行属于发起它的那个视图，放弃追加。
        if (current()) {
          appendEntry(set, {
            kind: 'session_event',
            text: `${summary}（${formatTurnDuration(Date.now() - startedAt)}）· /memory 查看`,
            warning: !succeeded,
          })
        }
      } catch (e) {
        if (!current()) return
        const msg = e instanceof Error ? e.message : String(e)
        if (current()) {
          appendEntry(set, { kind: 'error', text: `记忆整合失败: ${msg}` })
        }
      }
      if (!current()) return
      set((s) => ({
        ...(s.statusText === DREAM_STATUS ? { statusText: prevStatus } : {}),
        ...(s.memoryCommandPending?.sessionId === sessionId
          ? { memoryCommandPending: undefined }
          : {}),
      }))
    },

    /**
     * Delete one note (x.ai/memory/forget). `expectedContentHash` is the BLAKE3
     * hex of the previewed bytes — the store refuses a mismatch, so a note
     * edited after the preview survives with the agent's own explanation.
     */
    forgetMemoryNote: async (path: string, expectedContentHash: string) => {
      const current = currentExtension(get, 'grok.memory', true)
      const sessionId = sessionExtension(get(), 'grok.memory', true) ? sessionOf(get) : undefined
      if (!sessionId) {
        set({ memoryNotice: { text: '无活动会话，无法删除记忆文件', error: true } })
        return { ok: false, message: '无活动会话' }
      }
      try {
        const res = await transport.providers.grok.memoryForget(sessionId, path, expectedContentHash)
        if (!current()) return { ok: false, message: '会话已切换' }
        if (res.outcome === 'forgotten') {
          set({
            memoryNotice: {
              text: res.wasAlreadyForgotten ? '该记忆文件已不存在（已删除）' : '已删除该记忆文件',
              error: false,
            },
          })
          // Drop the row locally, then resync with the store's own listing.
          const cur = get().memoryListing
          if (cur) set({ memoryListing: { ...cur, files: cur.files.filter((f) => f.path !== path) } })
          void get().refreshMemory()
          return { ok: true, message: '已删除' }
        }
        set({ memoryNotice: { text: res.message, error: true } })
        return { ok: false, message: res.message }
      } catch (e) {
        if (!current()) return { ok: false, message: '会话已切换' }
        void get().refreshMemory()
        const msg = e instanceof Error ? e.message : String(e)
        set({ memoryNotice: { text: `删除记忆文件失败: ${msg}`, error: true } })
        return { ok: false, message: msg }
      }
    },
  } satisfies Partial<ChatState>
}
