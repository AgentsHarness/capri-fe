// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { ChatState, SetState } from './types'
import type { SessionInfo } from '../../api/types'
import { applyRosterPatch, parseRosterPatch, preserveRosterCensus, beginRosterRead } from './rosterPatch'

function stateWith(sessions: SessionInfo[]): ChatState {
  return { sessions } as unknown as ChatState
}

function bind(state: ChatState): SetState {
  return (partial) => {
    Object.assign(state, typeof partial === 'function' ? partial(state) : partial)
  }
}

const live = (over: Partial<SessionInfo> = {}): SessionInfo => ({
  sessionId: 's1',
  cwd: '/w',
  title: 'older title',
  status: { state: 'active', busy: true, awaitingInput: false, lastActiveAt: 10 },
  hasTasks: true,
  bgCount: 3,
  bgRunning: 2,
  ...over,
})

describe('parseRosterPatch', () => {
  it('空 params / 非数组 → null（调用方必须整表重拉）', () => {
    expect(parseRosterPatch(undefined)).toBeNull()
    expect(parseRosterPatch({})).toBeNull()
    expect(parseRosterPatch({ upserted: 'x' })).toBeNull()
  })

  it('接受 camelCase 与 snake_case 的 sessionId，跳过无 id 的行', () => {
    const p = parseRosterPatch({
      upserted: [{ sessionId: 'a' }, { session_id: 'b' }, { title: 'no id' }],
      removed: ['c', { sessionId: 'd' }],
    })
    expect(p?.upserted.map((r) => r.sessionId)).toEqual(['a', 'b'])
    expect(p?.removed).toEqual(['c', 'd'])
  })
})

describe('applyRosterPatch', () => {
  it('只改行里出现的字段：census 三兄弟缺失时保留旧值', () => {
    const state = stateWith([live()])
    const set = bind(state)
    const { changed } = applyRosterPatch(set, () => state, {
      upserted: [
        {
          sessionId: 's1',
          status: { state: 'idle', busy: false, awaitingInput: false },
        } as SessionInfo,
      ],
      removed: [],
    })
    expect(changed).toBe(true)
    const row = state.sessions[0]
    expect(row.status?.busy).toBe(false)
    // 行里没有这些字段——不能因为缺失就把徽章清零
    expect(row.hasTasks).toBe(true)
    expect(row.bgCount).toBe(3)
    expect(row.bgRunning).toBe(2)
    expect(row.title).toBe('older title')
  })

  it('名册里没有的会话不凭空插入，并回报 unknown 让调用方整表拉', () => {
    const state = stateWith([live()])
    const set = bind(state)
    const { changed, unknown } = applyRosterPatch(set, () => state, {
      upserted: [{ sessionId: 'new-one', cwd: '/other' } as SessionInfo],
      removed: [],
    })
    expect(changed).toBe(false)
    expect(unknown).toBe(1)
    expect(state.sessions.map((s) => s.sessionId)).toEqual(['s1'])
  })

  it('removed 里的会话从名册剔除', () => {
    const state = stateWith([live(), live({ sessionId: 's2' })])
    const set = bind(state)
    const { changed } = applyRosterPatch(set, () => state, { upserted: [], removed: ['s2'] })
    expect(changed).toBe(true)
    expect(state.sessions.map((s) => s.sessionId)).toEqual(['s1'])
  })

  it('行内容没变时不写 store（避免无意义的 re-render）', () => {
    const state = stateWith([live()])
    const set = vi.fn(bind(state))
    const { changed } = applyRosterPatch(set, () => state, {
      upserted: [live()],
      removed: [],
    })
    expect(changed).toBe(false)
    expect(set).not.toHaveBeenCalled()
  })

  it('补丁携带旧白名单之外的字段时也算变化并写回', () => {
    const state = stateWith([live()])
    const set = vi.fn(bind(state))
    const { changed } = applyRosterPatch(set, () => state, {
      upserted: [{ sessionId: 's1', meta: { model: 'grok-5' } } as SessionInfo],
      removed: [],
    })
    expect(changed).toBe(true)
    expect(set).toHaveBeenCalledTimes(1)
    expect(state.sessions[0].meta).toEqual({ model: 'grok-5' })
    // 未携带的字段仍然保留。
    expect(state.sessions[0].title).toBe('older title')
    expect(state.sessions[0].bgRunning).toBe(2)
  })
})

describe('preserveRosterCensus', () => {
  it('旧快照不能恢复已撤回的停滞提醒，独立的后台任务计数仍需更新', () => {
    const state = stateWith([live({ stallId: 'old' })])
    const read = beginRosterRead(() => state)
    applyRosterPatch(bind(state), () => state, { upserted: [{ sessionId: 's1', stallId: '' }], removed: [] })
    const result = preserveRosterCensus(state.sessions, [live({ stallId: 'old', bgRunning: 0 })], read.changed)
    read.finish()
    expect(result[0]).toMatchObject({ stallId: '', bgRunning: 0 })
  })

  it('请求在途期间到达的显式 bgRunning:0 补丁不被旧快照盖回，status 仍取新响应', () => {
    const prev = [live({ sessionId: 'race-a', hasTasks: true, bgRunning: 2, bgCount: undefined })]
    delete prev[0].bgCount
    const state = stateWith(prev)
    const read = beginRosterRead(() => state)
    applyRosterPatch(bind(state), () => state, {
      upserted: [{ sessionId: 'race-a', bgRunning: 0 } as SessionInfo],
      removed: [],
    })
    expect(state.sessions[0].bgRunning).toBe(0)

    const stale = [
      { sessionId: 'race-a', cwd: '/w', bgRunning: 2, hasTasks: false, status: { state: 'idle', busy: false } as never },
      { sessionId: 'other', cwd: '/w', bgRunning: 1 },
    ]
    const out = preserveRosterCensus(state.sessions, stale, read.changed)
    read.finish()
    expect(out[0]).toMatchObject({ bgRunning: 0, hasTasks: true, status: { state: 'idle', busy: false } })
    expect('bgCount' in out[0]).toBe(false)
    // 未收到补丁的会话保留响应原对象（引用不变）
    expect(out[1]).toBe(stale[1])
  })

  it('非 census 补丁不推进会话的 census 标记', () => {
    const prev = [live({ sessionId: 'meta-only' })]
    const state = stateWith(prev)
    const read = beginRosterRead(() => state)
    applyRosterPatch(bind(state), () => state, {
      upserted: [{ sessionId: 'meta-only', title: 'renamed' } as SessionInfo],
      removed: [],
    })
    const stale = [live({ sessionId: 'meta-only', bgRunning: 9 })]
    expect(preserveRosterCensus(state.sessions, stale, read.changed)).toBe(stale)
    read.finish()
  })

  it('补丁晚到顺序保护：请求结束后才到达的补丁照常由 applyRosterPatch 覆盖', () => {
    const prev = [live({ sessionId: 'late-a', bgRunning: 1 })]
    const next = [live({ sessionId: 'late-a', bgRunning: 4 })]
    const read = beginRosterRead(() => stateWith(prev))
    expect(preserveRosterCensus(prev, next, read.changed)).toBe(next)
    read.finish()
  })
})
