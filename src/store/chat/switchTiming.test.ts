// @vitest-environment node
import { CAPABILITY_VERSION } from '../../api/types/session.generated'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { transport } from '../../api/client'
import { LocalTransport } from '../../api/localTransport'
import type { HostStatus, WorkspaceSummary } from '../../api/types'
import { KEY } from '../../lib/keys'
import { removeKey, saveStr } from '../../lib/storage'
import { useChatStore } from './store'

vi.mock('../../api/client', () => ({
  transport: {
    onEvent: vi.fn(() => () => {}),
    getConnectionMode: vi.fn(() => 'hub'),
    getHost: vi.fn(),
    setHost: vi.fn(async () => {}),
    reportViewingSession: vi.fn(),
    verifyLocalRoute: vi.fn(async () => {}),
    isGuest: vi.fn(() => false),
    isLocalDirect: vi.fn(() => false),
    queueStatus: vi.fn(async () => ({ queue: [] })),
    prefsOrigin: vi.fn(() => ''),
    providers: { grok: { settings: vi.fn(async () => ({})) } },
    status: vi.fn(),
    emitLocal: vi.fn(),
    listSessions: vi.fn(),
    workspaceListRecent: vi.fn(),
    workspaceList: vi.fn(),
  },
}))

const get = useChatStore.getState
const row = { sessionId: 'b-session', cwd: '/w', runtimeId: 'pi' }
const active = { hostId: 'b', capabilityVersion: CAPABILITY_VERSION, ready: true, sessionId: row.sessionId, cwd: row.cwd,
  roster: [{ ...row, busy: false, awaitingInput: false, state: 'idle' as const }] }
const late = { sessionId: 'stale', cwd: '/old' }
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

function recent(session: WorkspaceSummary) {
  return { groups: [{ cwd: session.cwd, label: session.cwd, sessions: [session] }], count: 1 }
}

function delayLists(session: WorkspaceSummary, sessionsDelay = 800, workspaceDelay = 900) {
  vi.mocked(transport.listSessions).mockImplementationOnce(async () => {
    await sleep(sessionsDelay)
    return { sessions: [session] }
  })
  vi.mocked(transport.workspaceListRecent).mockImplementationOnce(async () => {
    await sleep(workspaceDelay)
    return recent(session)
  })
}

function delayStatus(status: HostStatus, ms: number) {
  vi.mocked(transport.status).mockImplementationOnce(async () => {
    await sleep(ms)
    return status
  })
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.resetAllMocks()
  useChatStore.setState({
    ...useChatStore.getInitialState(),
    mode: 'hub', selectedHostId: 'a', hostId: 'a', runtimeHost: 'a',
    hosts: ['a', 'b'].map(hostId => ({ hostId, hostName: hostId, ready: true, online: true })),
    loadHistory: vi.fn(async () => {}),
    prefetchRunningTasks: vi.fn(async () => []),
  }, true)
  vi.mocked(transport.getHost).mockImplementation(() => get().selectedHostId ?? null)
  vi.mocked(transport.emitLocal).mockImplementation(event => get().handleEvent(event))
  vi.mocked(transport.status).mockImplementation(async () => ({ hostId: get().selectedHostId, capabilityVersion: CAPABILITY_VERSION, ready: true }))
  vi.mocked(transport.listSessions).mockResolvedValue({ sessions: [row] })
  vi.mocked(transport.workspaceListRecent).mockResolvedValue(recent(row))
})

afterEach(async () => {
  // 即使断言失败也收完在飞请求，避免单飞闸门跨用例占用。
  await vi.advanceTimersByTimeAsync(10000)
  removeKey(KEY.workspaceMode)
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

it('共用端口已由另一台设备认领，800 ms 复验超时不阻塞首批中继请求和历史加载', async () => {
  const hub = 'https://hub.example'
  const local = new LocalTransport('', 'hub-key')
  local.setConnectionMode('hub', hub)
  vi.stubGlobal('location', new URL(hub))
  const sharedPort = 'http://127.0.0.1:8765/api/hosts'
  const first = { hosts: [{ hostId: 'a', local: true }] }
  vi.stubGlobal('fetch', vi.fn(async () => Response.json(first)))
  await local.discoverLocalHost([{ hostId: 'a', port: 8765 }, { hostId: 'b', port: 8765 }])
  expect(local.getLocalHostId()).toBe('a')

  const started = Date.now()
  const requests: { url: string; auth: string | null; at: number }[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    requests.push({ url, auth: new Headers(init.headers).get('Authorization'), at: Date.now() - started })
    if (url === sharedPort) {
      return new Promise<Response>((_, reject) => {
        init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true })
      })
    }
    await sleep(100)
    if (url.includes('/api/status')) return Response.json(active)
    if (url.includes('/api/sessions?')) return Response.json({ sessions: [row] })
    return Response.json({ result: [{ info: { id: row.sessionId, cwd: row.cwd } }] })
  }))
  vi.mocked(transport.setHost).mockImplementation(local.setHost.bind(local))
  vi.mocked(transport.verifyLocalRoute).mockImplementation(local.verifyLocalRoute.bind(local))
  vi.mocked(transport.status).mockImplementation(local.status.bind(local))
  vi.mocked(transport.listSessions).mockImplementation(local.listSessions.bind(local))
  vi.mocked(transport.workspaceListRecent).mockImplementation(local.workspaceListRecent.bind(local))
  const switching = get().switchHost('b')
  await vi.advanceTimersByTimeAsync(100)
  expect(requests.filter(r => r.url === sharedPort)).toEqual([{ url: sharedPort, auth: null, at: 0 }])
  const calls = requests.filter(r => r.url !== sharedPort)
  expect(calls).toHaveLength(3)
  for (const path of ['status', 'sessions', 'session-summaries/workspace-list-recent']) {
    expect(calls).toContainEqual({ url: `${hub}/api/${path}?host=b`, auth: 'Bearer hub-key', at: 0 })
  }
  expect(get().loadHistory).toHaveBeenCalledWith(row.sessionId, row.cwd, expect.anything())
  expect(get().sessions).toEqual([row])
  expect(get().workspaces[0]?.sessions[0]?.sessionId).toBe(row.sessionId)
  await switching
  await vi.advanceTimersByTimeAsync(800)
  expect(local.activeRouteFor('b')).toBe('relay')
  expect(requests).toHaveLength(4)
})

// 四组中继耗时依次为状态、会话名册、最近 50 条工作区摘要，单位为毫秒。
it.each([
  [987, 1472, 1172],
  [869, 1492, 640],
  [877, 1110, 645],
  [1153, 1006, 643],
])('切换时并行请求各一次，耗时 %d / %d / %d ms', async (statusDelay, sessionsDelay, workspaceDelay) => {
  delayStatus({ hostId: 'b', capabilityVersion: CAPABILITY_VERSION, ready: true }, statusDelay)
  delayLists(row, sessionsDelay, workspaceDelay)
  const switching = get().switchHost('b')
  await vi.advanceTimersByTimeAsync(0)
  expect(transport.listSessions).toHaveBeenCalledOnce()
  expect(transport.workspaceListRecent).toHaveBeenCalledOnce()
  expect(transport.status).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(Math.max(statusDelay, sessionsDelay, workspaceDelay))
  await switching
  expect(get().conn).toBe('ready')
  expect(get().selectedHostId).toBe('b')
  expect(get().sessions).toEqual([row])
  expect(get().workspaces[0]?.sessions).toEqual([row])
  expect(get().workspaceLoading).toBe(false)
  await vi.advanceTimersByTimeAsync(5000)
  expect(transport.listSessions).toHaveBeenCalledOnce()
  expect(transport.workspaceListRecent).toHaveBeenCalledOnce()
})

it.each([
  { name: '一致', sessions: [row], reads: 1 },
  { name: '缺行', sessions: [], reads: 2 },
  { name: '运行时冲突', sessions: [{ ...row, runtimeId: 'old' }], reads: 2 },
  { name: '目录冲突', sessions: [{ ...row, cwd: '/other' }], reads: 2 },
])('hello 先到，活跃会话与名册$name', async ({ sessions, reads }) => {
  vi.mocked(transport.status).mockResolvedValueOnce(active)
  vi.mocked(transport.listSessions).mockImplementationOnce(async () => {
    await sleep(900)
    return { sessions }
  })
  await get().switchHost('b')
  expect(get().sessions).toEqual([row])
  await vi.advanceTimersByTimeAsync(2500)
  expect(get().sessions).toEqual([row])
  expect(transport.listSessions).toHaveBeenCalledTimes(reads)
  expect(transport.workspaceListRecent).toHaveBeenCalledOnce()
})

it('名册先到，hello 更正活跃会话目录并保留标题', async () => {
  delayStatus(active, 500)
  vi.mocked(transport.listSessions).mockResolvedValueOnce({ sessions: [{ ...row, title: '标题', cwd: '/other' }] })
  const switching = get().switchHost('b')
  await vi.advanceTimersByTimeAsync(500)
  await switching
  expect(get().sessions).toEqual([{ ...row, title: '标题' }])
  expect(transport.listSessions).toHaveBeenCalledOnce()
})

it.each([
  { name: '不含活跃会话', summary: { ...row, sessionId: 'another' }, reads: 1 },
  { name: '未声明运行时', summary: { ...row, runtimeId: undefined }, reads: 1 },
  { name: '运行时冲突', summary: { ...row, runtimeId: 'old' }, reads: 2 },
  { name: '目录冲突', summary: { ...row, cwd: '/other' }, reads: 2 },
])('hello 先到，最近一页摘要$name', async ({ summary, reads }) => {
  vi.mocked(transport.status).mockResolvedValueOnce(active)
  vi.mocked(transport.workspaceListRecent).mockImplementationOnce(async () => {
    await sleep(500)
    return recent(summary)
  })
  await get().switchHost('b')
  await vi.advanceTimersByTimeAsync(1000)
  expect(get().workspaces[0]?.sessions).toEqual([reads === 1 ? summary : row])
  expect(transport.workspaceListRecent).toHaveBeenCalledTimes(reads)
  expect(transport.listSessions).toHaveBeenCalledOnce()
})

it('忙碌握手后仍可接收全量工作区', async () => {
  saveStr(KEY.workspaceMode, 'full')
  vi.mocked(transport.status).mockResolvedValueOnce({ ...active, busy: true,
    roster: [{ ...row, busy: true, awaitingInput: false, state: 'active' }] })
  vi.mocked(transport.workspaceList).mockImplementation(async () => {
    await sleep(500)
    return recent(row).groups
  })
  await get().switchHost('b')
  expect(get().conn).toBe('busy')
  await vi.advanceTimersByTimeAsync(1000)
  expect(get().workspaces[0]?.sessions).toEqual([row])
  expect(get().workspaceLoading).toBe(false)
  expect(transport.workspaceList).toHaveBeenCalledOnce()
  expect(transport.workspaceListRecent).not.toHaveBeenCalled()
})

it.each(['disconnect', 'second-handshake', 'switch-again', 'return-to-b'])('旧响应不得短暂写入列表：%s', async change => {
  delayLists(late)
  let sawStale = false
  const unsub = useChatStore.subscribe(state => {
    if (state.sessions.some(s => s.sessionId === late.sessionId) || state.workspaces.some(g => g.cwd === late.cwd)) sawStale = true
  })
  try {
    await get().switchHost('b')
    await vi.advanceTimersByTimeAsync(200)
    if (change === 'disconnect' || change === 'second-handshake') {
      if (change === 'disconnect') {
        get().handleEvent({ type: 'hub_conn', online: false })
        get().handleEvent({ type: 'hub_conn', online: true })
      }
      get().handleEvent({ type: 'hello', hostId: 'b', capabilityVersion: CAPABILITY_VERSION, ready: true })
    } else {
      await get().switchHost('a')
      if (change === 'return-to-b') await get().switchHost('b')
    }
    await vi.advanceTimersByTimeAsync(5000)
    expect(sawStale).toBe(false)
    expect(get().sessions).toEqual([row])
    expect(get().workspaces[0]?.sessions).toEqual([row])
  } finally {
    unsub()
  }
})

it('同设备普通重连不能复用握手前的列表', async () => {
  useChatStore.setState({ conn: 'connecting', runtimeHost: undefined, workspaceEpoch: 5 })
  delayLists(late)
  const loading = get().refreshSessionLists(1, { immediate: true })
  get().handleEvent({ type: 'hello', hostId: 'a', capabilityVersion: CAPABILITY_VERSION, ready: true })
  await vi.advanceTimersByTimeAsync(1000)
  await loading
  expect(get().sessions).toEqual([row])
  expect(get().workspaces[0]?.sessions).toEqual([row])
})

it.each([false, true])('跨 Host 定位在 503 后继续，除非用户已另建草稿 %s', async changed => {
  const destination = { ...row, state: 'running' as const, title: '处理中', agent: 'pi', at: 123 }
  const resume = vi.fn(async () => {})
  useChatStore.setState({ continueSession: resume })
  vi.mocked(transport.status).mockRejectedValueOnce(new Error('503')).mockResolvedValueOnce({
    ...active, sessionId: 'other', cwd: '/other',
  })
  await get().switchHost('b', destination)
  expect(resume).not.toHaveBeenCalled()
  if (changed) get().resetToEmpty('/draft')
  await get().refreshHosts({ hosts: get().hosts })
  expect(get().runtimeHost).toBe('b')
  if (changed) {
    expect(resume).not.toHaveBeenCalled()
    expect(get().emptyCwd).toBe('/draft')
  } else {
    expect(resume).toHaveBeenCalledExactlyOnceWith('b-session', '/w')
  }
})

it('请求先失败，首次握手后仍补试一次', async () => {
  delayStatus(active, 1000)
  vi.mocked(transport.listSessions).mockRejectedValueOnce(new Error('502'))
  vi.mocked(transport.workspaceListRecent).mockRejectedValueOnce(new Error('502'))
  const switching = get().switchHost('b')
  await vi.advanceTimersByTimeAsync(3999)
  await switching
  expect(transport.listSessions).toHaveBeenCalledOnce()
  expect(transport.workspaceListRecent).toHaveBeenCalledOnce()
  await vi.advanceTimersByTimeAsync(5000)
  expect(transport.listSessions).toHaveBeenCalledTimes(2)
  expect(transport.workspaceListRecent).toHaveBeenCalledTimes(2)
  expect(get().workspaces[0]?.sessions).toEqual([row])
})

it('请求在飞时进入访客身份，拒绝管理员名册与分组，也不再补拉', async () => {
  delayLists(late)
  await get().switchHost('b')
  useChatStore.setState({ guestIdentity: { role: 'guest', guest: { id: 'guest', label: '', expiresAt: 0 }, sessions: [] } })
  const refresh = get().refreshSessionLists(1, { immediate: true })
  await vi.advanceTimersByTimeAsync(5000)
  await refresh
  expect(get().sessions).toEqual([])
  expect(get().workspaces).toEqual([])
  expect(get().workspaceLoading).toBe(false)
  expect(transport.listSessions).toHaveBeenCalledOnce()
  expect(transport.workspaceListRecent).toHaveBeenCalledOnce()
})
