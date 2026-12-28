// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { AcpEvent } from '../../../api/types'
import { connectedRuntime } from '../../../test/runtime'
import type { ChatState, SetState } from '../types'
import { handleExtSessionEvent } from './extSession'

function makeStore(initial: Partial<ChatState> = {}) {
  let state = { entries: [], sessionId: 's1', sessions: [], ...initial } as ChatState
  const set = vi.fn(
    (patch: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
      state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) }
    },
  )
  const get = () => state
  return { set: set as unknown as SetState, get, state: () => state }
}

const sessionsChanged = (params?: Record<string, unknown>) =>
  ({ type: 'sessions_changed', params }) as AcpEvent

it('a delayed Grok config_removed event keeps a deleted server out of the list and preserves disabled entries', () => {
  const servers = [{ name: 'paused', enabled: false }]
  const { set, get } = makeStore({ mcpServers: servers, mcpVersion: 1, syncMcpServers: vi.fn() })
  for (const name of ['deleted', 'paused']) {
    handleExtSessionEvent(set, get, {
      type: 'mcp_server_status', sessionId: 's1', params: { name, status: 'unavailable', reason: 'config_removed' },
    } as AcpEvent)
  }
  expect(get().mcpServers).toEqual(servers)
  expect(get().mcpVersion).toBeGreaterThan(1)
})

it('file restoration invalidates diffs without replacing branch metadata', () => {
  const gitInfo = { branch: 'feature', isWorktree: true, mainRepo: '/repo' }
  const { set, get } = makeStore({ cwd: '/ws', gitInfo, refreshGitInfo: vi.fn() })
  const event = { type: 'git_head_changed', sessionId: 's1', params: { filesChanged: true, cwd: '/ws' } } as AcpEvent
  handleExtSessionEvent(set, get, event)
  expect(get().workspaceGitRevision).toBe(1)
  expect(get().gitInfo).toEqual(gitInfo)
  handleExtSessionEvent(set, get, { ...event, sessionId: 'other' } as AcpEvent)
  expect(get().workspaceGitRevision).toBe(1)
})

describe('sessions_changed 的分流', () => {
  it('reloads a committed background turn only for its idle recipient', () => {
    const loadHistory = vi.fn(async () => undefined)
    const { set, get } = makeStore({ ...connectedRuntime('dsh'), conn: 'ready', selectedHostId: 'h',
      sessions: [{ sessionId: 's1', cwd: '/w', runtimeId: 'dsh' }], cwd: '/w', loadHistory,
      topTasks: [], detachedTasks: [], refreshSessionLists: vi.fn(), prefetchRunningTasks: vi.fn(async () => []) })
    const commit = sessionsChanged({ historySessionId: 's1' })
    handleExtSessionEvent(set, get, sessionsChanged({ historySessionId: 's2' }))
    set({ conn: 'busy' })
    handleExtSessionEvent(set, get, commit)
    expect(loadHistory).not.toHaveBeenCalled()
    set({ conn: 'ready' })
    handleExtSessionEvent(set, get, commit)
    expect(loadHistory).toHaveBeenCalledTimes(1)
    expect(loadHistory).toHaveBeenCalledWith('s1', '/w', expect.objectContaining({ awaitBeforeReplay: expect.any(Promise) }))
  })

  it('另一会话最后一个后台任务结束时立即清除徽标并保留历史状态', () => {
    const refreshSessionLists = vi.fn()
    const { set, get } = makeStore({
      sessions: [{ sessionId: 'other', runtimeId: 'codex', cwd: '/w', bgRunning: 1, hasTasks: true }],
      refreshSessionLists,
    })
    handleExtSessionEvent(set, get, sessionsChanged({
      upserted: [{ sessionId: 'other', runtimeId: 'codex', bgRunning: 0, hasTasks: true }],
    }))
    expect(get().sessions[0]).toMatchObject({ cwd: '/w', bgRunning: 0, hasTasks: true })
    expect(refreshSessionLists).not.toHaveBeenCalled()
  })

  it('带 upserted 的行级补丁：合并进列表，不触发整表重拉', () => {
    const refreshSessionLists = vi.fn()
    const { set, get, state } = makeStore({
      sessions: [
        {
          sessionId: 's1',
          cwd: '/w',
          title: 'keep',
          status: { state: 'active', busy: true },
          bgCount: 3,
        },
      ],
      refreshSessionLists,
    } as Partial<ChatState>)

    handleExtSessionEvent(set, get, sessionsChanged({
      upserted: [
        { sessionId: 's1', status: { state: 'idle', busy: false } },
      ],
    }))

    // 这是本次改动的核心收益：一次忙碌翻转不再换来一对全量拉取。
    expect(refreshSessionLists).not.toHaveBeenCalled()
    const row = state().sessions[0]
    expect(row.status?.busy).toBe(false)
    // census 字段不在补丁行里 → 不能被清零
    expect(row.bgCount).toBe(3)
    expect(row.title).toBe('keep')
  })

  it('空 params（结构变化）：仍然整表重拉', () => {
    const refreshSessionLists = vi.fn()
    const { set, get } = makeStore({
      sessions: [],
      refreshSessionLists,
    } as Partial<ChatState>)

    handleExtSessionEvent(set, get, sessionsChanged({}))

    expect(refreshSessionLists).toHaveBeenCalledTimes(1)
  })

  it('补丁里有日历里没有的会话：回落成整表重拉（缺 cwd / 摘要）', () => {
    const refreshSessionLists = vi.fn()
    const { set, get } = makeStore({
      sessions: [{ sessionId: 's1', cwd: '/w' }],
      refreshSessionLists,
    } as Partial<ChatState>)

    handleExtSessionEvent(set, get, sessionsChanged({
      upserted: [{ sessionId: 'brand-new', cwd: '/other' }],
    }))

    expect(refreshSessionLists).toHaveBeenCalledTimes(1)
    // 纠正是整表重拉里最不该等的：绕过闸门的 400ms 尾随窗口。
    expect(refreshSessionLists).toHaveBeenCalledWith(1, { immediate: true })
  })

  it('removed 生效且不需要重拉', () => {
    const refreshSessionLists = vi.fn()
    const { set, get, state } = makeStore({
      sessions: [
        { sessionId: 's1', cwd: '/w' },
        { sessionId: 's2', cwd: '/w' },
      ],
      refreshSessionLists,
    } as Partial<ChatState>)

    handleExtSessionEvent(set, get, sessionsChanged({ removed: ['s2'] }))

    expect(refreshSessionLists).not.toHaveBeenCalled()
    expect(state().sessions.map((s) => s.sessionId)).toEqual(['s1'])
  })
})
