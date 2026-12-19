// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { resetSessionState } from './reset'
import { runtime, clearHistoryWindowBuffer } from './globals'

vi.mock('./turnLifecycle', () => {
  const service = {
    clearSubagentSettleTimer: vi.fn(),
    clearTurnBlipTimer: vi.fn(),
  }
  return { ...service, turnTimersFor: () => service }
})

vi.mock('../../api/client', () => ({
  transport: {
    onEvent: vi.fn(() => () => {}),
    connect: vi.fn(),
    disconnect: vi.fn(),
    getConnectionMode: vi.fn(() => 'local'),
    prefsOrigin: vi.fn(() => ''),
    getPrefs: vi.fn(),
    putPrefs: vi.fn(),
  },
}))

import { clearSubagentSettleTimer, clearTurnBlipTimer } from './turnLifecycle'
import { useChatStore } from '../chat'

describe('resetSessionState', () => {
  beforeEach(() => {
    clearHistoryWindowBuffer()
    runtime.sessionSwitchGen = 0
    vi.clearAllMocks()
  })

  it('清空会话级状态并锚定空状态', () => {
    const set = vi.fn()
    resetSessionState(set as never)
    expect(runtime.sessionSwitchGen).toBe(1)
    const partial = set.mock.calls[0][0] as Record<string, unknown>
    expect(partial.entries).toEqual([])
    expect(partial.sessionId).toBeUndefined()
    expect(partial.cwd).toBeUndefined()
    expect(partial.liveStream).toBeNull()
    expect(partial.currentStreamStartMs).toBeUndefined()
    expect(partial.lastCompletedTurn).toBeUndefined()
    expect(partial.conn).toBe('ready')
    expect(partial.phaseText).toBe('就绪')
    // 操作反馈属于上一个会话，复位必须清掉（idleStatusLine 优先读它）。
    expect(partial.statusText).toBe('')
    expect(partial.newSessionPending).toBe(false)
    expect(partial.awaitingNext).toBe(false)
    expect(partial.planMode).toBe(false)
    expect(partial.catalogs).toBeUndefined()
    expect(partial.pending).toEqual([])
    expect(partial.toolIndex).toEqual({})
    expect(partial.subagentIndex).toEqual({})
    expect(partial.pendingSubagentFinishes).toEqual({})
    expect(partial.subagentViews).toEqual({})
    expect(partial.bgTaskIndex).toEqual({})
    expect(partial.topTasks).toEqual([])
    expect(partial.historyHasMore).toBe(false)
    expect(partial.historyLoading).toBe(false)
    expect(partial.historyLoadingMore).toBe(false)
    expect(partial.historySessionId).toBeUndefined()
    expect(partial.sessionTitle).toBeUndefined()
    expect(partial.goalState).toBeUndefined()
    expect(partial.workflowRuns).toEqual({})
    expect(partial.turnStartedAt).toBeUndefined()
    expect(partial.currentPromptId).toBeUndefined()
    expect(partial.genRate).toBeUndefined()
    expect(partial.scheduledTasks).toEqual([])
    expect(partial.usage).toBeUndefined()
    expect(partial.sessionStats).toBeUndefined()
    // 会话级瞬态：hook 等待态与状态行快照都跟着会话走（快照 send-only，
    // 回放不会重新注入；等待态只能由新会话的 hook_run_started 重新点亮）。
    expect(partial.runningHook).toBeNull()
    expect(partial.sessionStatus).toBeUndefined()
    // 空状态 worktree 是一次性意图：复位后必须回到关，不能带着上次的
    // 开关/路径进下一个空状态。
    expect(partial.emptyWorktree).toBe(false)
    expect(partial.emptyWorktreeLabel).toBeUndefined()
    expect(partial.emptyWorktreeBusy).toBe(false)
  })

  it('撤销在飞的子代理收口兜底与瞬断看门狗', () => {
    resetSessionState(vi.fn() as never)
    expect(clearSubagentSettleTimer).toHaveBeenCalledTimes(1)
    expect(clearTurnBlipTimer).toHaveBeenCalledTimes(1)
  })

  it('historyWindowBuffer 残留被清空', () => {
    runtime.historyWindowBuffer.push({ type: 'chunk', text: 'x' } as never)
    resetSessionState(vi.fn() as never)
    expect(runtime.historyWindowBuffer).toHaveLength(0)
  })

  it('重置后 idleStatusLine 不再返回上一个会话的操作反馈', () => {
    useChatStore.setState({ statusText: '已切换到 plan 模式', phaseText: '就绪' })
    useChatStore.getState().resetToEmpty()
    expect(useChatStore.getState().statusText).toBe('')
    expect(useChatStore.getState().idleStatusLine()).not.toBe('已切换到 plan 模式')
    expect(useChatStore.getState().idleStatusLine()).toBe('就绪')
  })
})
