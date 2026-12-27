import { beforeEach, describe, expect, it, vi } from 'vitest'
import { LocalTransport } from '../localTransport'
import type { HostInfo } from '../types'
import type { TransportCore } from '../transport'
import {
  clearHostRegistryHandoff,
  freshHostRegistry,
  hostsRpc,
  rememberHostRegistry,
} from './hosts'

function h(hostId: string, over: Partial<HostInfo> = {}): HostInfo {
  return { hostId, hostName: hostId, online: true, ...over }
}

function core(url: string, fetchImpl: (u: string) => Promise<Response>): TransportCore {
  return {
    url: (p: string) => `${url}${p}`,
    apiBase: () => url,
    prefsOrigin: () => url,
    mode: 'hub',
    fetch: (path: string) => fetchImpl(path),
  } as unknown as TransportCore
}

function json(data: unknown): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify(data), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }),
  )
}

it('跨设备概览强制使用授权中继，丢弃错误来源及未知状态', async () => {
  const row = { sessionId: 'same', runtimeId: 'grok', cwd: '/tmp', title: '工作', at: 100, state: 'approval' }
  const fetch = vi.fn(async () => json({ hostId: 'other', rows: [row, { ...row, state: 'bogus' }] }))
  const service = { ...core('', fetch), fetch, urlForHost: (id: string, path: string) => path + '?host=' + id }
  const signal = new AbortController().signal
  expect(await hostsRpc.hostOverview.call(service, 'other', signal)).toEqual([row])
  expect(fetch).toHaveBeenCalledWith('/api/session-overview?host=other', expect.anything(),
    expect.objectContaining({ forceRelay: true, signal }))
  await expect(hostsRpc.hostOverview.call(service, 'mine', signal)).rejects.toThrow()
})

describe('listHosts 注册表交接', () => {
  beforeEach(() => {
    clearHostRegistryHandoff()
    vi.unstubAllGlobals()
  })

  it('同端点已有交接快照 → 不再发请求，直接用快照', async () => {
    const fetchMock = vi.fn()
    rememberHostRegistry('https://hub.example/api/hosts', {
      hosts: [h('mba', { local: false })],
      defaultHostId: 'mba',
      authRequired: false,
    })
    const r = await hostsRpc.listHosts.call(core('https://hub.example', fetchMock))
    expect(fetchMock).not.toHaveBeenCalled()
    expect(r).toEqual({ hosts: [expect.objectContaining({ hostId: 'mba' })], defaultHostId: 'mba' })
  })

  it('端点不同不命中（本机 host 的注册表 ≠ hub 的注册表）', async () => {
    const fetchMock = vi.fn(() => json({ hosts: [h('other')] }))
    rememberHostRegistry('/api/hosts', { hosts: [h('mba')] })
    const r = await hostsRpc.listHosts.call(core('https://hub.example', fetchMock))
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(r.hosts[0].hostId).toBe('other')
  })

  it('交接窗口内可重复取用；超窗一律重问', async () => {
    vi.useFakeTimers()
    try {
      const fetchMock = vi.fn(() => json({ hosts: [h('fresh')] }))
      const c = core('https://hub.example', fetchMock)
      rememberHostRegistry('https://hub.example/api/hosts', { hosts: [h('stale')] })
      // 同一窗口里第二次仍然用快照（启动链四处要同一份文档）
      expect(freshHostRegistry('https://hub.example/api/hosts')?.hosts[0].hostId).toBe('stale')
      expect((await hostsRpc.listHosts.call(c)).hosts[0].hostId).toBe('stale')
      expect(fetchMock).not.toHaveBeenCalled()
      // 越过窗口年龄 → 快照作废，listHosts 回到真实请求
      vi.advanceTimersByTime(1600)
      expect(freshHostRegistry('https://hub.example/api/hosts')).toBeNull()
      expect((await hostsRpc.listHosts.call(c)).hosts[0].hostId).toBe('fresh')
      expect(fetchMock).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('刚看到离线的 Host 立即重新上线时，订阅回调读取最新注册表', async () => {
    const client = new LocalTransport('', '')
    const fetchMock = vi.fn(() => json({ hosts: [h('device')] }))
    const hub = core('https://hub.example', fetchMock)
    rememberHostRegistry('https://hub.example/api/hosts', { hosts: [h('device', { online: false })] })
    let refresh: ReturnType<typeof hostsRpc.listHosts> | undefined
    client.onEvent(() => { refresh = hostsRpc.listHosts.call(hub) })
    client.emitLocal({ type: 'hosts_changed' })
    expect((await refresh)?.hosts[0].online).toBe(true)
  })

  it('renameHost 写过后交接作废：随后的 listHosts 必须问到新名字', async () => {
    // 先放一份「改名前」的快照，模拟启动期交接已经存在
    rememberHostRegistry('https://hub.example/api/hosts', { hosts: [h('mba', { hostName: '旧' })] })
    const renameFetch = vi.fn(() => json({ ok: true }))
    await hostsRpc.renameHost.call(core('https://hub.example', renameFetch), 'mba', '新名字')
    const listFetch = vi.fn(() => json({ hosts: [h('mba', { hostName: '新名字' })] }))
    const r = await hostsRpc.listHosts.call(core('https://hub.example', listFetch))
    expect(listFetch).toHaveBeenCalledTimes(1)
    expect(r.hosts[0].hostName).toBe('新名字')
  })
})

describe('magpieUsage', () => {
  it('绑定所选设备和周期，保留零额度和部分失败，拒绝错台、错周期和损坏的数据', async () => {
    const t = new LocalTransport('', '')
    t.setConnectionMode('hub', 'https://hub.example')
    t.setHost('alpha')
    const totals = { calls: 2, errors: 0, input: 12, output: 0, cache_read: 0, cache_write: 0, reasoning: 0, unpriced: 0 }
    const usage = { ...totals, period: '7d', agents: [{ ...totals, name: 'example' }] }
    const quotas = [{ provider: 'provider', windows: [{ name: 'week', remaining: 0 }], usage: totals }]
    const snapshot = { hostId: 'alpha', usage, quotas }
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      expect(new URL(url).pathname).toBe('/api/host/magpie/usage')
      expect(Object.fromEntries(new URL(url).searchParams)).toEqual({ period: '7d', host: 'alpha' })
      expect(init?.cache).toBe('no-store')
      return json(snapshot)
    })
    vi.stubGlobal('fetch', fetchMock)
    try {
      const read = () => t.magpieUsage('alpha', '7d')
      expect(await read()).toEqual(snapshot)
      fetchMock.mockImplementationOnce((url: string) => {
        expect(Object.fromEntries(new URL(url).searchParams)).toEqual({ period: '7d', host: 'alpha', mode: 'refresh' })
        return json({ ...snapshot, refreshing: true })
      })
      expect((await t.magpieUsage('alpha', '7d', undefined, 'refresh')).refreshing).toBe(true)
      const partial = { hostId: 'alpha', usageError: 'unavailable', quotas }
      fetchMock.mockImplementationOnce(() => json(partial))
      expect(await read()).toEqual(partial)
      for (const invalid of [
        { hostId: 'beta' }, { usage: { ...usage, period: 'today' } }, { usage: { ...usage, models: [null] } },
        { quotas: [{ provider: 'test', windows: [{ name: 'x', remaining: '0' }] }] },
        { quotas: [{ provider: 'test', usage: { ...totals, input: -1 } }] },
        { usage: { ...usage, sessionCount: '3' } }, { refreshing: 'false' },
      ]) {
        fetchMock.mockImplementationOnce(() => json({ ...snapshot, ...invalid }))
        await expect(read()).rejects.toThrow()
      }
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('hostPerformance', () => {
  it('向选中的 Host 查询，拒绝错台和格式错误的快照', async () => {
    const t = new LocalTransport('', '')
    t.setConnectionMode('hub', 'https://hub.example')
    t.setHost('alpha')
    const snapshot = {
      hostId: 'alpha', logicalCpus: 8, cpuPercent: 25, memoryUsed: 100, memoryTotal: 200,
      capri: { pid: 123, name: 'Capri Host', cpuPercent: 0, rss: 10 }, agents: [],
    }
    const fetchMock = vi.fn((url: string) => {
      expect(url).toBe('https://hub.example/api/host/performance?host=alpha')
      return json(snapshot)
    })
    vi.stubGlobal('fetch', fetchMock)
    try {
      expect(await t.hostPerformance('alpha')).toEqual(snapshot)
      fetchMock.mockImplementationOnce(() => json({ ...snapshot, hostId: 'beta' }))
      await expect(t.hostPerformance('alpha')).rejects.toThrow()
      fetchMock.mockImplementationOnce(() => json({ ...snapshot, agents: [null] }))
      await expect(t.hostPerformance('alpha')).rejects.toThrow()
      fetchMock.mockImplementationOnce(async () => new Response('not found', { status: 404 }))
      await expect(t.hostPerformance('alpha')).rejects.toThrow(/升级/)
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('hubInfo', () => {
  it('GET /api/info → 解析 service/version，且走 hub origin', async () => {
    const fetchMock = vi.fn(() => json({ service: 'capri-hub', version: 'v0.5.0' }))
    const info = await hostsRpc.hubInfo.call(core('https://hub.example', fetchMock))
    expect(info).toEqual({ service: 'capri-hub', version: 'v0.5.0' })
    expect(fetchMock).toHaveBeenCalledWith('https://hub.example/api/info')
  })

  it('local 模式没有 hub origin → 直接拒绝', async () => {
    await expect(hostsRpc.hubInfo.call(core('', vi.fn()))).rejects.toThrow('仅 Hub 模式')
  })
})

describe('hubStats', () => {
  it('GET /api/stats → 解析 relay 段，且走 hub origin', async () => {
    const fetchMock = vi.fn(() =>
      json({
        ok: true,
        relay: { requests: 12, avgMs: 46, p95Ms: 180, errors: 1, inflight: 0 },
      }),
    )
    const stats = await hostsRpc.hubStats.call(core('https://hub.example', fetchMock))
    expect(stats.relay?.p95Ms).toBe(180)
    expect(fetchMock).toHaveBeenCalledWith('https://hub.example/api/stats')
  })

  it('老 hub 没有 relay 字段 → 返回空对象', async () => {
    const fetchMock = vi.fn(() => json({ ok: true, hosts: [] }))
    const stats = await hostsRpc.hubStats.call(core('https://hub.example', fetchMock))
    expect(stats).toEqual({})
  })
})

describe('prefs RPC', () => {
  it('putPrefs 回包没有 prefs 文档 → 返回 undefined，而不是伪造空文档', async () => {
    const fetchMock = vi.fn(() => json({ ok: true, version: 7 }))
    const res = await hostsRpc.putPrefs.call(
      core('https://hub.example', fetchMock),
      { entries: {} },
    )
    expect(res.version).toBe(7)
    expect(res.prefs).toBeUndefined()
  })

  it('putPrefs 回包带文档 → 原样返回，供调用方合并对账', async () => {
    const doc = { entries: { 'ws:/w': { v: '1', at: 1, site: 'me' } } }
    const fetchMock = vi.fn(() => json({ ok: true, version: 8, prefs: doc }))
    const res = await hostsRpc.putPrefs.call(
      core('https://hub.example', fetchMock),
      { entries: {} },
    )
    expect(res).toEqual({ version: 8, prefs: doc })
  })
})

describe('probeAccess 交出自己的注册表应答', () => {
  beforeEach(() => {
    clearHostRegistryHandoff()
    localStorage.clear()
  })

  it('门禁探测问过 hub /api/hosts 后，首个 listHosts 不再重问', async () => {
    const t = new LocalTransport('', 'tok')
    t.setConnectionMode('hub', 'https://hub.example')
    const hosts = [h('mba', { local: false }), h('mbp', { local: false })]
    const fetchMock = vi.fn(() => json({ hosts, defaultHostId: 'mba', authRequired: true }))
    vi.stubGlobal('fetch', fetchMock)
    expect(await t.probeAccess()).toBe('ok')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(await t.listHosts()).toEqual({ hosts, defaultHostId: 'mba' })
    // 同一次启动里那份 hub 注册表只被问了一遍
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('门禁没过（需要密钥）时不交接，listHosts 仍自己问', async () => {
    const t = new LocalTransport('', '')
    t.setConnectionMode('hub', 'https://hub.example')
    const fetchMock = vi.fn(() => json({ hosts: [h('mba')], authRequired: true }))
    vi.stubGlobal('fetch', fetchMock)
    expect(await t.probeAccess()).toBe('need_token')
    expect(await t.listHosts()).toEqual({ hosts: [h('mba')], defaultHostId: undefined })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('detectMode 问过的注册表直接回答门禁，probeAccess 不再发请求', async () => {
    const t = new LocalTransport('', 'tok')
    const fetchMock = vi.fn(() =>
      json({
        hosts: [h('mba'), h('mbp')],
        defaultHostId: 'mba',
        authRequired: true,
      }),
    )
    vi.stubGlobal('fetch', fetchMock)
    // 同源 hub 部署：base 空，detectMode 与 probeAccess 问的是同一个 URL
    const mode = await t.detectMode()
    expect(mode).toEqual({ mode: 'hub', hubUrl: '' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    // App 的真实顺序：detectMode 之后立刻 setConnectionMode，才谈得上门禁。
    // hub 模式下门禁那把就是 hub 槽。
    t.setConnectionMode('hub', mode.hubUrl)
    expect(await t.probeAccess()).toBe('ok')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    // 同一次启动里端口表与 host 列表也共用这一份：hub 的 /api/hosts 只问一次
    // （多出来的请求是本机 127.0.0.1 端口的近路探测，不算 hub 往返）。
    await t.discoverLocalHost()
    expect(await t.listHosts()).toEqual({
      hosts: [h('mba'), h('mbp')],
      defaultHostId: 'mba',
    })
    const hubAsks = fetchMock.mock.calls.filter(
      (args: unknown[]) => !String(args[0]).includes('127.0.0.1'),
    )
    expect(hubAsks).toHaveLength(1)
  })
})
