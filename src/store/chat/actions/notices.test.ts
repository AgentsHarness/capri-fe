// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { noticeActions } from './notices'
import type { ChatState, SetState } from '../types'

function makeStore(initial: Partial<ChatState> = {}) {
  let state = {
    sessionId: 'cur',
    completedNotices: {},
    sessions: [
      { sessionId: 'cur', title: '当前会话' },
      { sessionId: 'other', title: '别的会话' },
    ],
    ...initial,
  } as unknown as ChatState
  const set = vi.fn(
    (patch: Partial<ChatState> | ((s: ChatState) => Partial<ChatState>)) => {
      state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) }
    },
  )
  return { set: set as unknown as SetState, get: () => state, state: () => state }
}

describe('noteSessionCompleted', () => {
  it('别的会话跑完：记录 completedNotices', () => {
    const { set, get, state } = makeStore()
    noticeActions(set, get).noteSessionCompleted('other')
    expect(typeof state().completedNotices.other).toBe('number')
  })

  it('当前会话跑完：不记完成记录', () => {
    const { set, get, state } = makeStore()
    noticeActions(set, get).noteSessionCompleted('cur')
    expect(state().completedNotices.cur).toBeUndefined()
  })

  it('clearCompletedNotice 清除指定会话记录', () => {
    const { set, get, state } = makeStore({ completedNotices: { other: 123 } })
    noticeActions(set, get).clearCompletedNotice('other')
    expect(state().completedNotices.other).toBeUndefined()
  })

  it('超过 100 条时按时间戳裁剪最旧 50 条', () => {
    const initial: Record<string, number> = {}
    for (let i = 0; i < 100; i++) initial[`s${i}`] = i + 1
    const { set, get, state } = makeStore({ completedNotices: initial })
    noticeActions(set, get).noteSessionCompleted('newest')
    const keys = Object.keys(state().completedNotices)
    expect(keys).toHaveLength(51)
    expect(state().completedNotices.newest).toBeDefined()
    expect(state().completedNotices.s0).toBeUndefined()
    expect(state().completedNotices.s99).toBe(100)
  })
})
