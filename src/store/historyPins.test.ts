import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { HubPrefsDoc, PrefsEntries, SessionInfo, WorkspaceGroup } from '../api/types'
import { transport } from '../api/client'
import { clearHubPreferences, sortSessionsWithPins, sortWorkspacesWithPins, usePins } from './historyPins'
import { agentDefaults, setAgentDefaults } from './agentDefaults'
import { setGuestActive } from './chat/guestMode'
import {
  agentDefaultKey,
  alive as entryAlive,
  entriesFromView,
  feKey,
  mergeEntries,
  projectEntries,
  reuseLastSelectionKey,
  sameEntries,
  sessionKey,
  todoKey,
  wsKey,
} from './prefsEntries'
import { KEY } from '../lib/keys'

// historyPins 在模块顶层 transport.onEvent(...) 注册 prefs_changed 监听，
// 用 hoisted 数组捕获 handler 以便直接触发广播。
const handlers = vi.hoisted(() => [] as Array<(ev: unknown) => void>)

vi.mock('../api/client', () => ({
  transport: {
    onEvent: vi.fn((h: (ev: unknown) => void) => {
      handlers.push(h)
      return () => {}
    }),
    getPrefs: vi.fn(async (): Promise<{ prefs: HubPrefsDoc; version?: number }> => {
      throw new Error('未编排：测试里请先设置 hub')
    }),
    putPrefs: vi.fn(async (): Promise<{ version?: number; prefs?: HubPrefsDoc }> => {
      throw new Error('未编排：测试里请先设置 hub')
    }),
    prefsOrigin: vi.fn((): string => ''),
    // liteReplay 的默认值按部署模式现取（hub 开 / local 关）——本文件一律
    // 按 local 测，模式相关的断言在 liteReplay.test.ts 里。
    getConnectionMode: vi.fn((): string => 'local'),
    // 访客模式判定：本文件按管理员测（访客不读写 hub 文档）。
    isGuest: vi.fn((): boolean => false),
  },
}))

const HUB_PUSH_DEBOUNCE_MS = 500
const HUB_PUSH_RETRY_MS = 5000

// ── 测试用 hub：与 internal/hub/prefs.go 同一套条目合并语义 ─────────────
// Go 侧那份由 hub 自己的测试（internal/hub/prefs_test.go）保证；这里复用它
// 要验证的对象是 FE：合并/吸收/何时上推/失败怎么处理。
const hub = vi.hoisted(() => ({
  entries: {} as PrefsEntries,
  ver: 0,
  online: true,
  writes: [] as HubPrefsDoc[],
  broadcasts: 0,
}))

/** hub 的权威文档（投影由条目现算）；版本单独走响应的 version 字段。 */
function hubDoc(): HubPrefsDoc {
  const v = projectEntries(hub.entries)
  return {
    pinnedWorkspaces: v.pinnedWorkspaces,
    pinnedSessions: v.pinnedSessions,
    todos: v.todos as HubPrefsDoc['todos'],
    fePrefs: v.fePrefs,
    entries: { ...hub.entries },
  }
}

/** 别端的一次写入（合并 + 版本 +1），deliver=false 模拟本端不在线收不到。 */
function otherClientWrites(entries: PrefsEntries, deliver = true): void {
  hub.entries = mergeEntries(hub.entries, entries)
  hub.ver += 1
  hub.broadcasts += 1
  if (deliver) fireBroadcast(hubDoc(), hub.ver)
}

function fireBroadcast(doc: HubPrefsDoc, version: number): void {
  handlers[0]?.({ type: 'prefs_changed', params: { prefs: doc, version } })
}

/** 装好 getPrefs/putPrefs，让 store 与这份 hub 交互。 */
function wireHub(): void {
  vi.mocked(transport.prefsOrigin).mockReturnValue(hub.online ? 'http://hub' : '')
  vi.mocked(transport.getConnectionMode).mockReturnValue(hub.online ? 'hub' : 'local')
  vi.mocked(transport.getPrefs).mockImplementation(async () => {
    if (!hub.online) throw new Error('仅 Hub 模式支持置顶/待办持久化')
    return { prefs: hubDoc(), version: hub.ver }
  })
  vi.mocked(transport.putPrefs).mockImplementation(async (prefs) => {
    if (!hub.online) throw new Error('仅 Hub 模式支持置顶/待办持久化')
    hub.writes.push(JSON.parse(JSON.stringify(prefs)) as HubPrefsDoc)
    const next = mergeEntries(hub.entries, (prefs.entries ?? {}) as PrefsEntries)
    if (sameEntries(hub.entries, next)) return { version: hub.ver, prefs: hubDoc() }
    hub.entries = next
    hub.ver += 1
    return { version: hub.ver, prefs: hubDoc() }
  })
}

const localEntries = (): PrefsEntries => usePins.getState().entries
const pinned = (): string[] => [...usePins.getState().pinnedSessions]
const wsPinned = (): string[] => [...usePins.getState().pinnedWorkspaces]
const hubPinned = (): string[] => projectEntries(hub.entries).pinnedSessions
const pending = (): boolean => window.localStorage.getItem(KEY.historyPinsDirty) === '1'

beforeEach(async () => {
  hub.entries = {}
  hub.ver = 0
  hub.online = true
  hub.writes = []
  hub.broadcasts = 0
  usePins.setState({
    entries: {},
    pinnedWorkspaces: new Set<string>(),
    pinnedSessions: new Set<string>(),
    todos: {},
    fePrefs: {
      liteReplay: false,
      autoTodoNewSession: false,
      workspaceFullPath: false,
      entryFadeIn: true,
      streamTextSmooth: true,
      uiMotion: true,
      thoughtLines: 4,
      groupHoldMs: 1000,
      pageFlipOnSend: true,
    },
  })
  vi.mocked(transport.prefsOrigin).mockReturnValue('')
  vi.mocked(transport.getPrefs).mockRejectedValue(new Error('未编排'))
  vi.mocked(transport.putPrefs).mockRejectedValue(new Error('未编排'))
  // 跑完上一个测试遗留的防抖推送，别让它串进下一个测试的请求计数。
  await vi.advanceTimersByTimeAsync(HUB_PUSH_DEBOUNCE_MS + 5)
  vi.clearAllMocks()
  hub.writes = []
})

vi.useFakeTimers()

// ── 本地读写 ─────────────────────────────────────────────────────────

it('每个 Agent 最近的选择立即写入 Hub，清空内存后可同步恢复，离线缓存不包含模型', async () => {
  wireHub()
  const model = { modelId: 'demo/pi', reasoningEffort: 'low', contextWindow: 8192 }
  setAgentDefaults('laptop', 'pi', model)
  setAgentDefaults('laptop', 'codex', { modelId: 'demo/codex' })
  await vi.advanceTimersByTimeAsync(0)
  expect(JSON.parse(hub.entries[agentDefaultKey('laptop', 'pi', 'model')].v)).toEqual(model)
  usePins.setState({ entries: {} })
  await usePins.getState().syncPrefsFromHub()
  expect(agentDefaults('laptop', 'pi')).toEqual(model)
  expect(agentDefaults('laptop', 'codex')?.modelId).toBe('demo/codex')
  usePins.getState().toggleSessionPin('sample')
  expect(window.localStorage.getItem(KEY.historyPins)).not.toContain('demo/')
})

describe('仅 Hub 持久化的新对话默认值', () => {
  const key = agentDefaultKey('laptop', 'pi', 'model')
  const pair = { modelId: 'project/test', reasoningEffort: 'x-high' }

  it('跨端关闭时暂停读取和保存，重新开启后可恢复上次选择', async () => {
    wireHub()
    setAgentDefaults('laptop', 'pi', { ...pair, permission: 'read-only' })
    await vi.advanceTimersByTimeAsync(0)
    const at = Date.now() + 100
    otherClientWrites({ [reuseLastSelectionKey]: { v: 'false', at, site: 'other' } })
    expect(agentDefaults('laptop', 'pi')).toBeUndefined()
    setAgentDefaults('laptop', 'pi', { modelId: 'temporary', permission: 'full' })
    otherClientWrites({ [reuseLastSelectionKey]: { v: 'true', at: at + 1, site: 'other' } })
    expect(agentDefaults('laptop', 'pi')).toEqual({ ...pair, permission: 'read-only' })
    expect(localStorage.getItem(KEY.historyPins) ?? '').not.toContain(reuseLastSelectionKey)
  })

  it('模型和强度只有一条记录，跨端同步、清除或迟到的旧广播都不影响独立权限', async () => {
    wireHub()
    setAgentDefaults('laptop', 'pi', pair)
    expect(hub.writes).toHaveLength(1)
    expect(Object.keys(hub.entries)).toEqual([key])
    expect(JSON.parse(hub.entries[key].v)).toEqual(pair)
    setAgentDefaults('laptop', 'pi', { permission: 'read-only' })
    setAgentDefaults('desktop', 'pi', { modelId: 'other' })
    await vi.advanceTimersByTimeAsync(0)
    const stale = hubDoc()
    clearHubPreferences()
    expect(agentDefaults('laptop', 'pi')).toBeUndefined()
    await usePins.getState().syncPrefsFromHub()
    expect(agentDefaults('laptop', 'pi')).toEqual({ ...pair, permission: 'read-only' })
    expect(agentDefaults('laptop', 'codex')).toBeUndefined()
    expect(agentDefaults('desktop', 'pi')?.modelId).toBe('other')
    otherClientWrites({ [key]: { at: Date.now() + 100, site: 'remote', v: JSON.stringify({ modelId: 'fast' }) } })
    expect(agentDefaults('laptop', 'pi')).toEqual({ modelId: 'fast', permission: 'read-only' })
    setAgentDefaults('laptop', 'pi', { modelId: undefined })
    await vi.advanceTimersByTimeAsync(0)
    fireBroadcast(stale, 1)
    expect(hub.entries[key].d).toBe(true)
    expect(agentDefaults('laptop', 'pi')).toEqual({ permission: 'read-only' })
    usePins.getState().toggleSessionPin('sample')
    expect(localStorage.getItem(KEY.historyPins)).not.toContain('agentDefault:')
    expect(localStorage.getItem('capri-fe.agentDefaults')).toBeNull()
  })

  it('本地模式和访客均不能写默认值，也不接收浏览器缓存注入的权限和模型', () => {
    hub.online = false
    wireHub()
    setAgentDefaults('laptop', 'pi', pair)
    hub.online = true
    wireHub()
    setGuestActive(true)
    try {
      setAgentDefaults('laptop', 'pi', { permission: 'full' })
      fireBroadcast({ entries: { [key]: { v: JSON.stringify(pair), at: 1, site: 'guest' } } }, 1)
    } finally {
      setGuestActive(false)
    }
    expect(transport.putPrefs).not.toHaveBeenCalled()
    const payload = JSON.stringify({ v: 3, entries: {
      [key]: { v: JSON.stringify(pair), at: 200, site: 'tab' },
      [agentDefaultKey('laptop', 'pi', 'permission')]: { v: 'full', at: 201, site: 'tab' },
    } })
    localStorage.setItem(KEY.historyPins, payload)
    window.dispatchEvent(new StorageEvent('storage', { key: KEY.historyPins, newValue: payload }))
    expect(agentDefaults('laptop', 'pi')).toBeUndefined()
    expect(localStorage.getItem(KEY.historyPins)).not.toContain('agentDefault:')
  })

  it('写入失败只在内存保留并重试，不随本地偏好落盘', async () => {
    wireHub()
    vi.mocked(transport.putPrefs).mockRejectedValueOnce(new Error('offline'))
    setAgentDefaults('laptop', 'pi', pair)
    await vi.advanceTimersByTimeAsync(0)
    expect(usePins.getState().defaultsSync).toBe('retry')
    expect(hub.entries[key]).toBeUndefined()
    expect(localStorage.getItem(KEY.historyPins) ?? '').not.toContain('project/test')
    await vi.advanceTimersByTimeAsync(HUB_PUSH_RETRY_MS)
    expect(JSON.parse(hub.entries[key].v)).toEqual(pair)
    expect(usePins.getState().defaultsSync).toBeUndefined()
  })

  it('Hub 只回显其他偏好时不误报保存成功，重试不依赖浏览器的待推标记', async () => {
    wireHub()
    vi.mocked(transport.putPrefs).mockResolvedValueOnce({ version: 1, prefs: { entries: {
      [sessionKey('other')]: { v: '1', at: 1, site: 'remote' },
    } } })
    setAgentDefaults('laptop', 'pi', pair)
    await vi.advanceTimersByTimeAsync(0)
    expect(usePins.getState().defaultsSync).toBe('retry')
    expect(pending()).toBe(false)
    await vi.advanceTimersByTimeAsync(HUB_PUSH_RETRY_MS)
    expect(JSON.parse(hub.entries[key].v)).toEqual(pair)
    expect(usePins.getState().defaultsSync).toBeUndefined()
  })

  it('切换身份后旧的 GET 和 PUT 应答均不能把上一账号的默认值推给新账号', async () => {
    wireHub()
    const stale = { version: 1, prefs: { entries: { [key]: { v: JSON.stringify(pair), at: 1, site: 'old' } } } }
    vi.mocked(transport.getPrefs).mockResolvedValueOnce(stale)
    vi.mocked(transport.putPrefs).mockResolvedValueOnce(stale)
    const sync = usePins.getState().syncPrefsFromHub()
    setAgentDefaults('laptop', 'pi', pair)
    clearHubPreferences()
    await sync
    usePins.getState().toggleSessionPin('new-user')
    await vi.advanceTimersByTimeAsync(HUB_PUSH_DEBOUNCE_MS)
    expect(agentDefaults('laptop', 'pi')).toBeUndefined()
    expect(hub.entries[key]).toBeUndefined()
    expect(hubPinned()).toEqual(['new-user'])
  })
})

describe('本地置顶/待办', () => {
  it('toggleWorkspacePin 往返并落盘为条目（v3）', () => {
    usePins.getState().toggleWorkspacePin('/w/1')
    expect(wsPinned()).toEqual(['/w/1'])
    const raw = JSON.parse(window.localStorage.getItem(KEY.historyPins) ?? '{}') as {
      v: number
      entries: PrefsEntries
    }
    expect(raw.v).toBe(3)
    expect(raw.entries[wsKey('/w/1')].v).toBe('1')
    expect(raw.entries[wsKey('/w/1')].at).toBeGreaterThan(0)

    usePins.getState().toggleWorkspacePin('/w/1')
    expect(wsPinned()).toEqual([])
    const gone = JSON.parse(window.localStorage.getItem(KEY.historyPins) ?? '{}') as {
      entries: PrefsEntries
    }
    expect(gone.entries[wsKey('/w/1')].d).toBe(true) // 取消 = 墓碑，不是抹掉记录
  })

  it('setTodoStatus 设置与清除', () => {
    usePins.getState().setTodoStatus('s1', 'todo')
    expect(usePins.getState().todos['s1']).toBe('todo')
    usePins.getState().setTodoStatus('s1', 'completed')
    expect(usePins.getState().todos['s1']).toBe('completed')
    usePins.getState().setTodoStatus('s1', null)
    expect(usePins.getState().todos['s1']).toBeUndefined()
  })

  it('removeSessionPrefs 删除置顶与待办并写墓碑', () => {
    usePins.getState().toggleSessionPin('s1')
    usePins.getState().setTodoStatus('s1', 'todo')
    expect(usePins.getState().pinnedSessions.has('s1')).toBe(true)
    expect(usePins.getState().todos['s1']).toBe('todo')

    usePins.getState().removeSessionPrefs('s1')
    expect(usePins.getState().pinnedSessions.has('s1')).toBe(false)
    expect(usePins.getState().todos['s1']).toBeUndefined()
    expect(localEntries()[sessionKey('s1')].d).toBe(true)
    expect(localEntries()[todoKey('s1')].d).toBe(true)
  })

  it('removeSessionPrefs 未命中的会话不触发写入', () => {
    const before = localEntries()
    usePins.getState().removeSessionPrefs('not-exist')
    expect(localEntries()).toBe(before)
  })

  it('setFePrefs 局部合并，且 liteReplay 被显式选过后才进投影', () => {
    usePins.getState().setFePrefs({ liteReplay: false })
    expect(usePins.getState().fePrefs).toEqual({
      liteReplay: false,
      autoTodoNewSession: false,
      workspaceFullPath: false,
      entryFadeIn: true,
      streamTextSmooth: true,
      uiMotion: true,
      thoughtLines: 4,
      groupHoldMs: 1000,
      pageFlipOnSend: true,
      mobilePaneSwitcher: false,
    })
    expect(liveKeys(localEntries())).toEqual([feKey('liteReplay')])

    usePins.getState().setFePrefs({ liteReplay: true })
    expect(usePins.getState().fePrefs.liteReplay).toBe(true)
    expect(aliveKey(localEntries(), feKey('liteReplay'))).toBe(true)
  })

  it('setFePrefs autoTodoNewSession 开启后进条目并投影', () => {
    expect(usePins.getState().fePrefs.autoTodoNewSession).toBe(false)
    usePins.getState().setFePrefs({ autoTodoNewSession: true })
    expect(usePins.getState().fePrefs.autoTodoNewSession).toBe(true)
    expect(aliveKey(localEntries(), feKey('autoTodoNewSession'))).toBe(true)
    usePins.getState().setFePrefs({ autoTodoNewSession: false })
    expect(usePins.getState().fePrefs.autoTodoNewSession).toBe(false)
  })

  it('setFePrefs workspaceFullPath 默认关，开启后进条目并投影', () => {
    expect(usePins.getState().fePrefs.workspaceFullPath).toBe(false)
    usePins.getState().setFePrefs({ workspaceFullPath: true })
    expect(usePins.getState().fePrefs.workspaceFullPath).toBe(true)
    expect(localEntries()[feKey('workspaceFullPath')].v).toBe('true')
  })

  it('setFePrefs entryFadeIn 默认开，关闭后进条目并投影', () => {
    expect(usePins.getState().fePrefs.entryFadeIn).toBe(true)
    usePins.getState().setFePrefs({ entryFadeIn: false })
    expect(usePins.getState().fePrefs.entryFadeIn).toBe(false)
    expect(localEntries()[feKey('entryFadeIn')].v).toBe('false')
  })

  it('setFePrefs streamTextSmooth 默认开，关闭后进条目并投影', () => {
    expect(usePins.getState().fePrefs.streamTextSmooth).toBe(true)
    usePins.getState().setFePrefs({ streamTextSmooth: false })
    expect(usePins.getState().fePrefs.streamTextSmooth).toBe(false)
    expect(localEntries()[feKey('streamTextSmooth')].v).toBe('false')
  })

  it('setFePrefs uiMotion 默认开，关闭后进条目并投影', () => {
    expect(usePins.getState().fePrefs.uiMotion).toBe(true)
    usePins.getState().setFePrefs({ uiMotion: false })
    expect(usePins.getState().fePrefs.uiMotion).toBe(false)
    expect(localEntries()[feKey('uiMotion')].v).toBe('false')
  })

  it('setFePrefs thoughtLines 默认 4，数值偏好进条目并投影', () => {
    expect(usePins.getState().fePrefs.thoughtLines).toBe(4)
    usePins.getState().setFePrefs({ thoughtLines: 20 })
    expect(usePins.getState().fePrefs.thoughtLines).toBe(20)
    expect(localEntries()[feKey('thoughtLines')].v).toBe('20')
  })

  it('setFePrefs groupHoldMs 默认 1000，越界值投影时夹到 0–5000', () => {
    expect(usePins.getState().fePrefs.groupHoldMs).toBe(1000)
    usePins.getState().setFePrefs({ groupHoldMs: 1500 })
    expect(usePins.getState().fePrefs.groupHoldMs).toBe(1500)
    expect(localEntries()[feKey('groupHoldMs')].v).toBe('1500')

    usePins.getState().setFePrefs({ groupHoldMs: -20 })
    expect(usePins.getState().fePrefs.groupHoldMs).toBe(0)
    usePins.getState().setFePrefs({ groupHoldMs: 99_999 })
    expect(usePins.getState().fePrefs.groupHoldMs).toBe(5000)
  })

  it('hub 回 200 但没带 prefs 文档 → PENDING 保留，重试后才收口', async () => {
    wireHub()
    // 第一次写只回版本号（旧 hub / 代理截断）：不能据此清掉待推标记。
    vi.mocked(transport.putPrefs).mockResolvedValueOnce({ version: hub.ver })
    usePins.getState().toggleSessionPin('mine')
    await vi.advanceTimersByTimeAsync(HUB_PUSH_DEBOUNCE_MS)
    expect(transport.putPrefs).toHaveBeenCalledTimes(1)
    expect(pending()).toBe(true)
    expect(hubPinned()).toEqual([])

    // 兜底重试拿到带 entries 的权威文档 → 本地改动确实落 hub，才清 PENDING。
    await vi.advanceTimersByTimeAsync(HUB_PUSH_RETRY_MS)
    expect(transport.putPrefs).toHaveBeenCalledTimes(2)
    expect(pending()).toBe(false)
    expect(hubPinned()).toEqual(['mine'])
  })

  it('变更经 500ms 防抖合并为一次回写，文档只带条目', async () => {
    wireHub()
    usePins.getState().toggleWorkspacePin('/w/1')
    usePins.getState().setTodoStatus('s1', 'todo')
    expect(vi.mocked(transport.putPrefs)).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(HUB_PUSH_DEBOUNCE_MS)
    expect(transport.putPrefs).toHaveBeenCalledTimes(1)
    const doc = vi.mocked(transport.putPrefs).mock.calls[0]?.[0]
    expect(doc?.pinnedWorkspaces).toBeUndefined()
    expect(doc?.todos).toBeUndefined()
    expect(Object.keys(doc?.entries ?? {})).toHaveLength(2)
    expect(pending()).toBe(false)
  })
})

// ── 广播：合并而不是替换/忽略 ─────────────────────────────────────────

describe('prefs_changed 广播', () => {
  it('别端的新增与删除都直接合并进来', () => {
    usePins.getState().toggleSessionPin('mine')
    otherClientWrites({ [sessionKey('theirs')]: { v: '1', at: Date.now(), site: 'other' } })
    expect(pinned().sort()).toEqual(['mine', 'theirs'])
    otherClientWrites({ [sessionKey('mine')]: { v: '', at: Date.now() + 1000, site: 'other', d: true } })
    expect(pinned()).toEqual(['theirs'])
  })

  it('本地有还没推上去的改动时不再忽略广播（合并两边，互不覆盖）', () => {
    hub.online = false // 让本地这次改动注定推不出去 → 处于「未落地」状态
    usePins.getState().toggleSessionPin('unsent')
    hub.online = true
    otherClientWrites({ [sessionKey('theirs')]: { v: '1', at: Date.now(), site: 'other' } })
    expect(pinned().sort()).toEqual(['theirs', 'unsent'])
    // 待推的那条仍然在本地，等下一次机会上推
    expect(aliveKey(localEntries(), sessionKey('unsent'))).toBe(true)
  })

  it('陈旧广播压不住较新的本地删除（合并按条目取新）', () => {
    usePins.getState().toggleSessionPin('s1')
    const addedAt = localEntries()[sessionKey('s1')].at
    usePins.getState().toggleSessionPin('s1') // 取消（墓碑 at 更大）
    fireBroadcast(
      { ...hubDocFrom({ entries: { [sessionKey('s1')]: { v: '1', at: addedAt - 1, site: 'x' } } }) },
      1,
    )
    expect(pinned()).toEqual([])
  })

  it('hub_conn 上线补一次合并同步，掉线不触发', async () => {
    wireHub()
    otherClientWrites({ [sessionKey('s1')]: { v: '1', at: Date.now(), site: 'other' } }, false)
    handlers[0]?.({ type: 'hub_conn', online: true })
    await vi.advanceTimersByTimeAsync(0)
    expect(transport.getPrefs).toHaveBeenCalled()
    expect(pinned()).toEqual(['s1'])
    vi.mocked(transport.getPrefs).mockClear()
    handlers[0]?.({ type: 'hub_conn', online: false })
    await vi.advanceTimersByTimeAsync(0)
    expect(transport.getPrefs).not.toHaveBeenCalled()
  })
})

// ── 启动/重连同步 ────────────────────────────────────────────────────

describe('syncPrefsFromHub', () => {
  it('无 hub 地址时静默跳过（local 模式）', async () => {
    hub.online = false
    wireHub()
    await usePins.getState().syncPrefsFromHub()
    expect(transport.getPrefs).not.toHaveBeenCalled()
  })

  it('取消的置顶不会因本地陈旧缓存复活（两端交替使用的真实路径）', async () => {
    wireHub()
    // 本端与 hub 对齐时 s1 是置顶的
    otherClientWrites({ [sessionKey('s1')]: { v: '1', at: 1000, site: 'other' } })
    expect(pinned()).toEqual(['s1'])
    // 本端在 hub 之外取消，并且这一次没能落到 hub（离线 / 请求失败）
    usePins.getState().toggleSessionPin('s1')
    hub.online = false
    await vi.advanceTimersByTimeAsync(HUB_PUSH_DEBOUNCE_MS)
    expect(pinned()).toEqual([])
    expect(pending()).toBe(true)
    // 回到 hub：本地那条更晚的删除必须赢过 hub 上的旧置顶
    hub.online = true
    wireHub()
    await usePins.getState().syncPrefsFromHub()
    expect(pinned()).toEqual([])
    expect(hubPinned()).toEqual([]) // 取消确实落了 hub，而不是被旧文档冲回
  })

  it('本地缓存（旧版快照迁来的 at=0）压不过 hub 现状，只补齐 hub 没有的条目', async () => {
    wireHub()
    // hub：s1 置顶过又被删；本地：一份 v2 旧缓存同时写着 s1 置顶 + s2 置顶
    otherClientWrites(
      {
        [sessionKey('s1')]: { v: '1', at: 5000, site: 'other' },
        [sessionKey('s1') + 'x']: { v: '', at: 5000, site: 'other', d: true },
      },
      false,
    )
    hub.entries = { [sessionKey('s1')]: { v: '', at: 5000, site: 'other', d: true } }
    usePins.setState({ entries: entriesFromView({ pinnedSessions: ['s1', 's2'] }, 0, 'me-legacy') })
    await usePins.getState().syncPrefsFromHub()
    expect(pinned()).toEqual(['s2']) // 陈旧缓存里那条「还pin着」的 s1 没能复活
    expect(hubPinned()).toEqual(['s2']) // 补齐了 hub 从没见过的 s2，且没踩掉任何删除
  })

  it('与 hub 完全一致时不上推（不再每次启动都整份覆盖）', async () => {
    wireHub()
    otherClientWrites({ [sessionKey('s1')]: { v: '1', at: Date.now(), site: 'other' } })
    vi.mocked(transport.putPrefs).mockClear()
    const before = hub.ver
    await usePins.getState().syncPrefsFromHub()
    expect(transport.putPrefs).not.toHaveBeenCalled()
    expect(hub.ver).toBe(before)
  })

  it('离线期间攒下的改动在启动同步时合并上推，别端条目不丢', async () => {
    wireHub()
    otherClientWrites({ [sessionKey('theirs')]: { v: '1', at: 100, site: 'other' } }, false)
    hub.online = false
    usePins.getState().toggleSessionPin('mine')
    await vi.advanceTimersByTimeAsync(HUB_PUSH_DEBOUNCE_MS)
    hub.online = true
    wireHub()
    await usePins.getState().syncPrefsFromHub()
    expect(hubPinned().sort()).toEqual(['mine', 'theirs'])
    expect(pending()).toBe(false)
  })

  it('hub 回的条目直接对齐（响应始终带 entries）', async () => {
    vi.mocked(transport.prefsOrigin).mockReturnValue('http://hub')
    vi.mocked(transport.getPrefs).mockResolvedValue({
      prefs: {
        entries: {
          [wsKey('/x')]: { v: '1', at: 5, site: 'hub' },
          [todoKey('s1')]: { v: 'todo', at: 5, site: 'hub' },
        },
      },
      version: 4,
    })
    await usePins.getState().syncPrefsFromHub()
    expect(wsPinned()).toEqual(['/x'])
    expect(usePins.getState().todos['s1']).toBe('todo')
    expect(transport.putPrefs).not.toHaveBeenCalled()
  })

  it('写入失败保留待推标记与本地状态', async () => {
    vi.mocked(transport.prefsOrigin).mockReturnValue('http://hub')
    vi.mocked(transport.getPrefs).mockResolvedValue({ prefs: {}, version: 1 })
    vi.mocked(transport.putPrefs).mockRejectedValue(new Error('网络断了'))
    usePins.getState().toggleSessionPin('mine')
    await vi.advanceTimersByTimeAsync(HUB_PUSH_DEBOUNCE_MS)
    expect(pinned()).toEqual(['mine'])
    expect(pending()).toBe(true)
  })

  it('拉取失败绝不清空本地；未落地的写入照常再试一次', async () => {
    vi.mocked(transport.prefsOrigin).mockReturnValue('http://hub')
    vi.mocked(transport.getPrefs).mockRejectedValue(new Error('401'))
    vi.mocked(transport.putPrefs).mockRejectedValue(new Error('401'))
    usePins.getState().toggleSessionPin('mine')
    await vi.advanceTimersByTimeAsync(HUB_PUSH_DEBOUNCE_MS) // 这一轮写失败
    expect(pending()).toBe(true)
    vi.mocked(transport.putPrefs).mockResolvedValue({ version: 3, prefs: hubDoc() })
    vi.mocked(transport.putPrefs).mockClear()
    await usePins.getState().syncPrefsFromHub() // 拉不动也要把待推的再试一次
    expect(pinned()).toEqual(['mine'])
    expect(transport.putPrefs).toHaveBeenCalled()
  })

  it('推送失败保留待推标记（不会被误判成已同步）', async () => {
    wireHub()
    usePins.getState().toggleSessionPin('mine')
    vi.mocked(transport.putPrefs).mockRejectedValueOnce(new Error('网络断了'))
    await vi.advanceTimersByTimeAsync(HUB_PUSH_DEBOUNCE_MS)
    expect(pending()).toBe(true)
    expect(pinned()).toEqual(['mine']) // 本地状态不丢
  })

  it('v1 旧缓存（只有置顶）迁移后按最弱陈述参与合并', async () => {
    window.localStorage.setItem(
      KEY.historyPins,
      JSON.stringify({ workspaces: ['/old'], sessions: ['s-old'] }),
    )
    usePins.setState({
      entries: entriesFromView({ pinnedWorkspaces: ['/old'], pinnedSessions: ['s-old'] }, 0, 'me-legacy'),
    })
    wireHub()
    otherClientWrites({ [sessionKey('s-old')]: { v: '', at: 777, site: 'other', d: true } }, false)
    await usePins.getState().syncPrefsFromHub()
    expect(pinned()).toEqual([])
    expect(wsPinned()).toEqual(['/old'])
  })

  it('待办状态同理：别端清掉的待办不会被本地陈旧值请回来', async () => {
    wireHub()
    const past = Date.now() - 10_000
    otherClientWrites({ [todoKey('s1')]: { v: 'completed', at: past, site: 'me' } })
    otherClientWrites({ [todoKey('s1')]: { v: '', at: past + 1000, site: 'other', d: true } })
    expect(usePins.getState().todos['s1']).toBeUndefined()
    // 另一台拿着「completed」那份陈旧快照的端推一次
    fireBroadcast({ ...hubDoc(), entries: { ...hub.entries } }, hub.ver)
    usePins.setState((s) => ({
      entries: { ...s.entries, [todoKey('s1')]: { v: 'completed', at: past, site: 'stale' } },
    }))
    await usePins.getState().syncPrefsFromHub()
    expect(usePins.getState().todos['s1']).toBeUndefined()
    expect(hub.entries[todoKey('s1')].d).toBe(true)
  })

  it('多 Tab 本地同步：监听 storage 事件自动合并另一 Tab 的置顶与待办变更', () => {
    const cur = usePins.getState().entries
    const incomingEntries = {
      ...cur,
      [sessionKey('tab2-sess')]: { v: 'tab2-sess', at: Date.now() + 1000, site: 'tab2' },
      [todoKey('tab2-todo')]: { v: 'todo', at: Date.now() + 1000, site: 'tab2' },
    }
    const payload = JSON.stringify({ v: 3, entries: incomingEntries })
    window.localStorage.setItem(KEY.historyPins, payload)
    window.dispatchEvent(
      new StorageEvent('storage', {
        key: KEY.historyPins,
        newValue: payload,
      }),
    )

    expect(usePins.getState().pinnedSessions.has('tab2-sess')).toBe(true)
    expect(usePins.getState().todos['tab2-todo']).toBe('todo')
  })
})

// ── 排序 ─────────────────────────────────────────────────────────────

describe('排序（置顶 / 待办）', () => {
  const session = (id: string, over: Partial<SessionInfo> = {}): SessionInfo => ({
    sessionId: id,
    ...over,
  })
  const noCmp = (): number => 0

  it('sortWorkspacesWithPins：置顶工作区在前，其余保持原顺序', () => {
    const ws = (cwd: string): WorkspaceGroup => ({ cwd, label: cwd, sessions: [] })
    const wss = [ws('/a'), ws('/b'), ws('/c')]
    const out = sortWorkspacesWithPins(wss, new Set(['/c']))
    expect(out.map((g) => g.cwd)).toEqual(['/c', '/a', '/b'])
  })

  it('sortSessionsWithPins：置顶 > 待办 > 状态优先级 > cmp', () => {
    const sessions = [
      session('idle-a'),
      session('todo-c'),
      session('awaiting-d', { status: { state: 'awaiting' } }),
      session('idle-b'),
    ]
    const out = sortSessionsWithPins(
      sessions,
      new Set(['idle-b']),
      null,
      noCmp,
      { 'todo-c': 'todo' },
    )
    // 待办提升是组内主键（先于状态优先级）：置顶 > 待办 > awaiting > 空闲
    expect(out.map((s) => s.sessionId)).toEqual(['idle-b', 'todo-c', 'awaiting-d', 'idle-a'])
  })

  it('已完成的待办不升位（完成痕迹保留、排序回归正常）', () => {
    const sessions = [session('done-todo'), session('plain')]
    const out = sortSessionsWithPins(sessions, new Set(), null, noCmp, {
      'done-todo': 'completed',
    })
    // 两者同为空闲优先级，cmp 恒 0 → 保持原顺序
    expect(out.map((s) => s.sessionId)).toEqual(['done-todo', 'plain'])
  })
})

// ── 小工具 ───────────────────────────────────────────────────────────

const aliveKey = entryAlive

function liveKeys(entries: PrefsEntries): string[] {
  return Object.keys(entries)
    .filter((k) => aliveKey(entries, k))
    .sort()
}

/** 从一份投影/条目混合的 partial 文档造出完整 hub 文档（陈旧广播用例用）。 */
function hubDocFrom(partial: Partial<HubPrefsDoc>): HubPrefsDoc {
  const entries = partial.entries ?? {}
  const v = projectEntries(entries)
  return {
    pinnedWorkspaces: partial.pinnedWorkspaces ?? v.pinnedWorkspaces,
    pinnedSessions: partial.pinnedSessions ?? v.pinnedSessions,
    todos: (partial.todos ?? v.todos) as HubPrefsDoc['todos'],
    fePrefs: partial.fePrefs ?? v.fePrefs,
    entries,
  }
}
