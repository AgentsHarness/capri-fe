import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest'
import { LocalTransport } from './localTransport'
import { reconnectDelayMs } from './local/live'
import { loadGuestToken } from './credentials'
import { clearHostRegistryHandoff, rememberHostRegistry } from './rpc/hosts'

/** 注册表交接快照是模块级缓存（按 URL 键）：每个用例前清一次，否则上一条
 *  detectMode/probeAccess 存下的快照会被后一条的 listHosts 消费掉。 */
beforeEach(() => {
  clearHostRegistryHandoff()
})

/**
 * prefsOrigin 决定置顶/待办回写目的地：
 * - hub 模式 + 显式 hubUrl / lastHubUrl → 该地址；
 * - hub 模式 + 双空（部署版与 hub 同源，base 为空串）→ 页面 origin；
 * - local 模式 → 空串（仅 localStorage，不写 hub）。
 */
function makeTransport(): LocalTransport {
  return new LocalTransport()
}

describe('prefsOrigin', () => {
  beforeEach(() => {
    localStorage.clear()
  })

  it('默认 local 模式 → 空串', () => {
    const t = makeTransport()
    expect(t.prefsOrigin()).toBe('')
  })

  it('hub 模式 + 显式 hubUrl → 返回 hubUrl', () => {
    const t = makeTransport()
    t.setConnectionMode('hub', 'https://hub.example')
    expect(t.prefsOrigin()).toBe('https://hub.example')
  })

  it('hub 模式 + 空 hubUrl + lastHubUrl 有值（localStorage 遗留）→ lastHubUrl', () => {
    localStorage.setItem('capri-fe.hubUrl', 'https://hub.example')
    const t = makeTransport()
    t.setConnectionMode('hub', '')
    expect(t.prefsOrigin()).toBe('https://hub.example')
  })

  it('hub 模式 + 双空（同源部署）→ 回退页面 origin', () => {
    const t = makeTransport()
    t.setConnectionMode('hub', '')
    expect(t.prefsOrigin()).toBe(location.origin)
  })

  it('切回 local 模式 → 清空并返回空串', () => {
    const t = makeTransport()
    t.setConnectionMode('hub', 'https://hub.example')
    t.setConnectionMode('local', '')
    expect(t.getConnectionMode()).toBe('local')
    expect(t.prefsOrigin()).toBe('')
  })

  it('同源部署下 putPrefs 请求打到页面 origin 的 /api/prefs', async () => {
    const t = makeTransport()
    t.setConnectionMode('hub', '')
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    )
    vi.stubGlobal('fetch', fetchMock)
    try {
      await t.putPrefs({ pinnedWorkspaces: ['/x'], pinnedSessions: [], todos: {}, fePrefs: {} })
      expect(fetchMock).toHaveBeenCalledWith(
        `${location.origin}/api/prefs`,
        expect.objectContaining({ method: 'PUT' }),
      )
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('detectMode 认模式', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  /**
   * 新版 host：免鉴权的 /api/hosts 自己就带 mode/hubUrl/hostId，一次请求定
   * 模式，**不再问需鉴权的 /api/status**。这是「局域网 IP 打开内嵌页、浏览器
   * 手里还没有 host 那把」也能升 hub 的前提。
   */
  it('host 直连 + authRequired：只看 /api/hosts 就升到 hub，不问 status', async () => {
    const t = new LocalTransport('', 'secret-token')
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes('/api/status')) {
        throw new Error('status must not be requested — /api/hosts already carries mode')
      }
      return new Response(
        JSON.stringify({
          hosts: [{ hostId: 'mba', local: true }],
          authRequired: true,
          mode: 'hub',
          hubUrl: 'https://hub.example',
          hostId: 'mba',
          port: 8765,
        }),
        { status: 200 },
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    const r = await t.detectMode()
    expect(r).toEqual({
      mode: 'hub',
      hubUrl: 'https://hub.example',
      localHostId: 'mba',
      authRequired: true,
    })
    expect(fetchMock.mock.calls.map((c) => String(c[0]))).toEqual(['/api/hosts'])
  })

  /** 纯 local（host 没配 HUB_URL）：锁本机，hostId 照样带回来。 */
  it('host 直连 + 未配 HUB_URL → local 模式', async () => {
    const t = makeTransport()
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            hosts: [{ hostId: 'mba', local: true }],
            authRequired: false,
            mode: 'local',
            hostId: 'mba',
          }),
          { status: 200 },
        ),
      ),
    )
    expect(await t.detectMode()).toEqual({
      mode: 'local',
      hubUrl: '',
      localHostId: 'mba',
      authRequired: false,
    })
  })

  /**
   * 不带 mode 的 200 应答是 hub 的注册表：没有 mode 就不再去问 status。
   */
  it('无 mode 的注册表应答直接判 hub，不再问 status', async () => {
    const t = new LocalTransport('', 'secret-token')
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response(
        JSON.stringify({
          hosts: [{ hostId: 'mba', local: true }],
          authRequired: true,
        }),
        { status: 200 },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)
    expect(await t.detectMode()).toEqual({ mode: 'hub', hubUrl: '' })
    expect(fetchMock.mock.calls.map((c) => String(c[0]))).toEqual(['/api/hosts'])
  })

  /**
   * 关键回归（曾经的事故）：探测请求被网络打断时**不能**盲判 local ——
   * 那会连带把 hub 模式与刚输入的密钥一起丢掉。mode:null = 不可知，
   * 调用方（App）留在原地让用户重试。
   */
  it('网络失败 → mode:null，不改模式也不动密钥', async () => {
    localStorage.setItem('capri-fe.token', 'hub-secret')
    const t = new LocalTransport('', 'hub-secret')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )
    expect(await t.detectMode()).toEqual({ mode: null, hubUrl: '' })
    // 什么都没被改动：模式没被切成 local（仍是探测前的默认态），hub 槽那把还在
    expect(localStorage.getItem('capri-fe.token')).toBe('hub-secret')
    expect(t.getConnectionMode()).toBe('local')
    // 槽没被抹的证据：认定成 hub 模式后，门禁那把立刻就是它
    t.setConnectionMode('hub', 'https://hub.example')
    expect(t.getAccessToken()).toBe('hub-secret')
  })

  it('非直连 hub：只打 hosts，不发 status', async () => {
    const t = makeTransport()
    const fetchMock = vi.fn(async (url: string) => {
      if (String(url).includes('/api/status')) {
        throw new Error('status must not be requested for multi-host hub')
      }
      return new Response(
        JSON.stringify({ hosts: [{ hostId: 'h-a', local: false }], defaultHostId: 'h-a' }),
        { status: 200 },
      )
    })
    vi.stubGlobal('fetch', fetchMock)
    const r = await t.detectMode()
    expect(r).toEqual({ mode: 'hub', hubUrl: '' })
    expect(fetchMock.mock.calls.map((c) => String(c[0]))).toEqual(['/api/hosts'])
  })
})

// 补一个 getPrefs 同源路径（上面 putPrefs 已覆盖 fetch 拼 URL 逻辑，
// 这里验证读取侧返回文档解析结果）。
describe('getPrefs (same-origin)', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('hub 模式 + 空 hubUrl → 从页面 origin 拉取', async () => {
    const t = makeTransport()
    t.setConnectionMode('hub', '')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({ ok: true, prefs: { pinnedWorkspaces: ['/x'] }, version: 7 }),
          { status: 200 },
        ),
      ),
    )
    const { prefs, version } = await t.getPrefs()
    expect(fetch).toHaveBeenCalledWith(`${location.origin}/api/prefs`, expect.objectContaining({ cache: 'no-store' }))
    expect(prefs).toEqual({ pinnedWorkspaces: ['/x'] })
    expect(version).toBe(7)
  })

  it('putPrefs 只发文档本体（hub 按条目合并，无条件写）', async () => {
    const t = makeTransport()
    t.setConnectionMode('hub', 'https://hub.example')
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response(
        JSON.stringify({ ok: true, version: 8, prefs: { pinnedWorkspaces: [] } }),
        { status: 200 },
      ),
    )
    vi.stubGlobal('fetch', fetchMock)
    try {
      const res = await t.putPrefs({ pinnedWorkspaces: [] })
      expect(res.version).toBe(8)
      const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as {
        prefs?: unknown
        baseVersion?: number
      }
      expect(body.baseVersion).toBeUndefined()
      expect(body.prefs).toEqual({ pinnedWorkspaces: [] })
    } finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('urlForHost（跨 host 读别的 host）', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('hub 模式 → hub base + 指定 host，不用选中 host', () => {
    const t = makeTransport()
    t.setConnectionMode('hub', 'https://hub.example')
    t.setHost('mine')
    expect(t.urlForHost('other', '/api/extensions/grok/models/list')).toBe(
      'https://hub.example/api/extensions/grok/models/list?host=other',
    )
  })

  it('源 host 恰是选中 host 且有本机近路时仍走 hub（不做近路判定）', async () => {
    const t = makeTransport()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo) => {
        const url = String(input)
        // 仅本机端口探测应答（自报身份 = mine）。
        if (/^http:\/\/127\.0\.0\.1:\d+\/api\/hosts$/.test(url)) {
          return new Response(
            JSON.stringify({
              hosts: [{ hostId: 'mine', local: true }],
              authRequired: false,
            }),
            { status: 200 },
          )
        }
        return new Response('{}', { status: 200 })
      }),
    )
    t.setConnectionMode('hub', 'https://hub.example')
    await t.discoverLocalHost([{ hostId: 'mine', port: 8765 }])
    // 近路可用时 setHost 会开本机 SSE（jsdom 没有 EventSource）。
    vi.stubGlobal(
      'EventSource',
      class {
        static readonly OPEN = 1
        static readonly CLOSED = 2
        readyState = 1
        onopen: (() => void) | null = null
        onmessage: ((m: MessageEvent) => void) | null = null
        onerror: (() => void) | null = null
        close() {}
      },
    )
    t.setHost('mine')
    // 选中 host 的近路已建立：普通请求直连 127.0.0.1，但问「另一台」时
    // 仍然必须走 hub 的 ?host= 中继（否则会打到本机这台）。
    expect(t.apiUrl('/api/extensions/grok/models/list')).toBe('http://127.0.0.1:8765/api/extensions/grok/models/list')
    expect(t.urlForHost('other', '/api/extensions/grok/models/list')).toBe(
      'https://hub.example/api/extensions/grok/models/list?host=other',
    )
  })

  it('local 模式 / 空 hostId → null（没有第二台可问）', () => {
    const t = makeTransport()
    expect(t.urlForHost('other', '/api/extensions/grok/models/list')).toBeNull()
    t.setConnectionMode('hub', 'https://hub.example')
    expect(t.urlForHost('', '/api/extensions/grok/models/list')).toBeNull()
    expect(t.urlForHost('   ', '/api/extensions/grok/models/list')).toBeNull()
  })
})

describe('url：未选 host 时以页面自身的 host 兜底', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  /**
   * tray 打开的 /settings 是 Host 自己提供的页面：App 启动只认出了
   * 本机 hostId，没有走会话初始化，selectedHostId 为空。此时请求若不带
   * ?host=，hub 会转给「最近心跳的那台」——多台在线时状态徽标每次轮询
   * 都可能来自不同机器。页面 origin 就是这台时必须固定指向它。
   */
  it('hub 模式 + 页面自身是某台 host + 未选 host → 固定 ?host=页面这台', () => {
    const t = makeTransport()
    t.setConnectionMode('hub', 'https://hub.example')
    t.setLocalHostId('mba', false)
    expect(t.getHost()).toBeNull()
    expect(t.apiUrl('/api/hub/state')).toBe('https://hub.example/api/hub/state?host=mba')
  })

  it('显式选中的 host 优先于页面自身这台', () => {
    const t = makeTransport()
    t.setConnectionMode('hub', 'https://hub.example')
    t.setLocalHostId('mba', false)
    t.setHost('vps')
    expect(t.apiUrl('/api/hub/state')).toBe('https://hub.example/api/hub/state?host=vps')
  })

  it('页面不是 capri-host（部署版前端）→ 维持 hub 默认 host 的旧行为', () => {
    const t = makeTransport()
    t.setConnectionMode('hub', 'https://hub.example')
    expect(t.apiUrl('/api/hub/state')).toBe('https://hub.example/api/hub/state')
  })
})

describe('forceRelay（跨 host 请求的钥匙与 401 归因）', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  /**
   * 最容易搞错的一种部署：页面 origin 就是选中 host（内嵌前端 / 同源部署），
   * 于是它有一条 port 0 的「页面 origin 近路」。此时跨 host 读的 URL 是相对
   * 路径，如果按普通请求判定，`isLocalRequest` 会说「这是本机直达」，于是
   * 不加 hub 钥匙（那台开放），401 也归因到那台 host 头上——把 hub 的拒绝
   * 记成本机房间被拒。forceRelay 必须钉死「这就是打 hub」。
   */
  const HUB_URL = 'https://hub.example'

  function pageOriginSetup() {
    const t = makeTransport()
    t.setConnectionMode('hub', '')
    // 顺序有意：setAccessToken 按模式落槽，先设 hub 模式它才进 hub 槽。
    t.setAccessToken('hub-key')
    t.setLocalHostId('mine', false)
    // 页面 origin 近路可用时 setHost 会开本机 SSE（jsdom 没有 EventSource）。
    vi.stubGlobal(
      'EventSource',
      class {
        static readonly OPEN = 1
        readyState = 1
        onopen: (() => void) | null = null
        onmessage: ((m: MessageEvent) => void) | null = null
        onerror: (() => void) | null = null
        close() {}
      },
    )
    t.setHost('mine')
    return t
  }

  it('页面 origin 就是选中 host 时，跨 host 请求仍出示 hub 槽钥匙并打 hub 路径', async () => {
    const t = pageOriginSetup()
    expect(t.getLocalBase()).toBe('')
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ ok: true, models: [] }), { status: 200 }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const models = await t.providers.grok.listCustomModelsFromHost('other')
    expect(models).toEqual([])
    // 路径与钥匙都在传输层定死：走 hub 的 ?host= 中继，出示 hub 槽那把
    // （页面 origin 那条 port 0 近路绝不能被认领）。
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('/api/extensions/grok/models/list?host=other')
    expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get('Authorization')).toBe(
      'Bearer hub-key',
    )
  })

  it('跨 host 请求被 401 拒绝：只清 hub 槽，本机近路与那台房间钥匙都不动', async () => {
    const t = pageOriginSetup()
    t.setRouteChoice('mine', 'direct')
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, _init?: RequestInit) => new Response('{}', { status: 401 })),
    )
    await expect(t.providers.grok.listCustomModelsFromHost('other')).rejects.toThrow()
    expect(t.getLocalRoute('mine')).not.toBeNull()
    expect(t.getRouteChoice('mine')).toBe('direct')
    expect(t.getAccessToken()).toBe('')
  })

  it('不设 forceRelay 的普通请求仍按选中 host 的近路判定（回归保护）', async () => {
    const t = pageOriginSetup()
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ ok: true, models: [] }), { status: 200 }),
    )
    vi.stubGlobal('fetch', fetchMock)
    await t.providers.grok.listCustomModels()
    // 本机那台不设 FE_TOKEN：近路请求不带任何钥匙（也不该把 hub 密钥漏出去）。
    expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get('Authorization')).toBeNull()
  })

  it('hub 模式 + 显式 hubUrl：跨 host 请求打远端 hub 而不是选中 host 的近路', async () => {
    const t = makeTransport()
    t.setConnectionMode('hub', HUB_URL)
    t.setAccessToken('hub-key')
    t.setHost('mine')
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response(JSON.stringify({ ok: true, models: [] }), { status: 200 }),
    )
    vi.stubGlobal('fetch', fetchMock)
    await t.providers.grok.listCustomModelsFromHost('other')
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(`${HUB_URL}/api/extensions/grok/models/list?host=other`)
    expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get('Authorization')).toBe(
      'Bearer hub-key',
    )
  })
})

describe('discoverLocalHost', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  it('按 hub 下发的 port 探测本机，命中则写入 localBase + localHostId', async () => {
    const t = makeTransport()
    t.setConnectionMode('hub', 'https://hub.example')
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo) => {
        const url = String(input)
        if (url.includes('127.0.0.1:8765/api/hosts')) {
          return new Response(
            JSON.stringify({
              authRequired: true,
              hosts: [{ hostId: 'mba', hostName: 'MBA', local: true, online: true }],
            }),
            { status: 200 },
          )
        }
        return new Response('nope', { status: 404 })
      }),
    )
    const id = await t.discoverLocalHost([
      { hostId: 'mba', port: 8765, online: true },
      { hostId: 'other', port: 9000, online: true },
    ])
    expect(id).toBe('mba')
    expect(t.getLocalHostId()).toBe('mba')
    expect(t.getLocalBase()).toBe('http://127.0.0.1:8765')
  })

  it('本机应答的 hostId 与 hub 条目不一致则跳过', async () => {
    const t = makeTransport()
    t.setConnectionMode('hub', 'https://hub.example')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        new Response(
          JSON.stringify({
            hosts: [{ hostId: 'someone-else', local: true }],
          }),
          { status: 200 },
        ),
      ),
    )
    const id = await t.discoverLocalHost([{ hostId: 'mba', port: 8765 }])
    expect(id).toBeNull()
    expect(t.getLocalHostId()).toBeNull()
    expect(t.getLocalBase()).toBe('')
  })

  it('本机无服务时保持未发现', async () => {
    const t = makeTransport()
    t.setConnectionMode('hub', 'https://hub.example')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('Failed to fetch')
      }),
    )
    const id = await t.discoverLocalHost([{ hostId: 'mba', port: 8765 }])
    expect(id).toBeNull()
  })

  /** capri-host 在 127.0.0.1:<port> 上的应答形状（单 host + local:true）。 */
  function hostBody(hostId: string, authRequired = false) {
    return {
      authRequired,
      hosts: [{ hostId, hostName: hostId, local: true, online: true }],
    }
  }

  /**
   * 按端口号编排本机应答；返回被探过的端口序列，供「探了几次」断言。
   * 没编排到的端口一律 404（等价于该端口无服务）。
   */
  function stubLocalPorts(byPort: Record<number, unknown>) {
    const probed: number[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo) => {
        const m = /^http:\/\/127\.0\.0\.1:(\d+)\/api\/hosts$/.exec(String(input))
        if (!m) return new Response(JSON.stringify({ hosts: [] }), { status: 200 })
        const port = Number(m[1])
        probed.push(port)
        const body = byPort[port]
        if (body === undefined) return new Response('nope', { status: 404 })
        return new Response(JSON.stringify(body), { status: 200 })
      }),
    )
    return probed
  }

  /** 本机 SSE 实例（jsdom 无 EventSource，桩出来供测试灌事件）。 */
  const sseInstances: Array<{
    url: string
    self: { onmessage: ((m: MessageEvent) => void) | null }
  }> = []
  function stubEventSource() {
    sseInstances.length = 0
    vi.stubGlobal(
      'EventSource',
      class {
        static readonly OPEN = 1
        static readonly CLOSED = 2
        readyState = 1
        onopen: (() => void) | null = null
        onmessage: ((m: MessageEvent) => void) | null = null
        onerror: (() => void) | null = null
        constructor(url: string) {
          sseInstances.push({ url, self: this })
        }
        close() {}
      },
    )
  }

  async function openPageHost(mode: 'local' | 'hub', hostname = 'localhost') {
    const reload = vi.fn()
    vi.stubGlobal('location', { hostname, reload, href: 'http://' + hostname + '/' })
    stubEventSource()
    const t = makeTransport()
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({
      mode, hostId: 'mba', hubUrl: 'https://hub.example', instanceId: 'first',
    })))
    const boot = await t.detectMode()
    t.setConnectionMode(mode, boot.hubUrl)
    t.setLocalHostId(boot.localHostId!)
    if (mode === 'hub') await t.setHost('mba')
    else t.connect()
    return { t, reload }
  }

  function hello(instanceId?: string, hostId = 'mba') {
    return new MessageEvent('message', { data: JSON.stringify({ type: 'hello', hostId, instanceId }) })
  }

  it.each(['local', 'hub'] as const)('%s 下 localhost 同进程重连正常收事件，新进程仅刷新一次', async mode => {
    const { t, reload } = await openPageHost(mode)
    const events: unknown[] = []
    t.onEvent(ev => events.push(ev))
    const sse = t.es!
    sse.onmessage!(hello('first'))
    sse.onmessage!(hello())
    sse.onmessage!(hello('first'))
    expect(events).toHaveLength(3)
    expect(reload).not.toHaveBeenCalled()
    sse.onmessage!(hello('second'))
    sse.onmessage?.(hello('second'))
    expect(reload).toHaveBeenCalledTimes(1)
    expect(events).toHaveLength(3)
  })

  it('重新建连保留页面启动标识，已关闭的 SSE 不能触发刷新', async () => {
    const { t, reload } = await openPageHost('local', '[::1]')
    const previous = t.es!
    t.connect()
    previous.onmessage?.(hello('second'))
    expect(reload).not.toHaveBeenCalled()
    t.es!.onmessage!(hello('second'))
    expect(reload).toHaveBeenCalledTimes(1)
  })

  it('局域网页面和切到另一端口的直连都不按页面进程标识刷新', async () => {
    const lan = await openPageHost('local', '192.168.1.10')
    lan.t.es!.onmessage!(hello('second'))
    expect(lan.reload).not.toHaveBeenCalled()
    lan.t.disconnect()

    const { t, reload } = await openPageHost('hub')
    t.localRoutes.set('mbp', { base: 'http://127.0.0.1:8766', port: 8766, probe: 'open', authRequired: false })
    await t.setHost('mbp')
    t.es!.onmessage!(hello('other', 'mbp'))
    expect(reload).not.toHaveBeenCalled()
    expect(t.isLocalDirect()).toBe(true)
    t.disconnect()
  })

  it('重启后 SSE 永久关闭，免鉴权探测确认新进程才刷新', async () => {
    const { t, reload } = await openPageHost('local', '127.0.0.1')
    const probe = vi.fn(async () => Response.json({ instanceId: 'second' }))
    vi.stubGlobal('fetch', probe)
    const sse = t.es!
    Object.defineProperty(sse, 'readyState', { value: EventSource.CLOSED })
    sse.onerror!(new Event('error'))
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
    expect(probe).toHaveBeenCalledWith('/api/hosts', expect.objectContaining({ cache: 'no-store' }))
  })

  it('本机走中继时按页面源复核，切走后忽略迟到的重启应答', async () => {
    const { t, reload } = await openPageHost('hub')
    t.setRouteChoice('mba', 'relay')
    let respond!: (res: Response) => void
    const pending = new Promise<Response>(resolve => { respond = resolve })
    const probe = vi.fn().mockReturnValueOnce(pending)
      .mockResolvedValueOnce(Response.json({ instanceId: 'second' }))
    vi.stubGlobal('fetch', probe)
    t.emitLocal({ type: 'hosts_changed' })
    await t.setHost(null)
    respond(Response.json({ instanceId: 'second' }))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(reload).not.toHaveBeenCalled()
    await t.setHost('mba')
    t.emitLocal({ type: 'hosts_changed' })
    await vi.waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
    expect(probe).toHaveBeenCalledWith('/api/hosts', expect.anything())
  })

  it('本机 SSE 上的 hello 自报了别的 hostId：近路立即作废，回落 hub 中继', async () => {
    const t = makeTransport()
    stubEventSource()
    // 编排本机应答：以前这几条用例没 stub fetch，实际是打到开发机上真在跑的
    // 8765 —— 那台设了 FE_TOKEN 就会让近路停在 pending，用例随环境漂移。
    stubLocalPorts({ 8765: hostBody('mba') })
    t.setConnectionMode('hub', 'https://hub.example')
    await t.discoverLocalHost([{ hostId: 'mba', port: 8765 }])
    t.setHost('mba')
    expect(t.isLocalDirect()).toBe(true)
    const sse = sseInstances[sseInstances.length - 1]
    expect(sse?.url).toBe('http://127.0.0.1:8765/events')
    // 端口被另一台 host 接管：应答者自报 mbp
    sse!.self.onmessage?.({
      data: JSON.stringify({ type: 'hello', hostId: 'mbp', ready: true }),
    } as MessageEvent)
    expect(t.getLocalRoute('mba')).toBeNull()
    expect(t.isLocalDirect()).toBe(false)
    expect(t.apiUrl('/api/sessions')).toBe('https://hub.example/api/sessions?host=mba')
  })

  it('本机 SSE 上自报身份一致的 hello 不影响近路', async () => {
    const t = makeTransport()
    stubEventSource()
    stubLocalPorts({ 8765: hostBody('mba') })
    t.setConnectionMode('hub', 'https://hub.example')
    await t.discoverLocalHost([{ hostId: 'mba', port: 8765 }])
    t.setHost('mba')
    const sse = sseInstances[sseInstances.length - 1]
    sse!.self.onmessage?.({
      data: JSON.stringify({ type: 'hello', hostId: 'mba', ready: true }),
    } as MessageEvent)
    expect(t.isLocalDirect()).toBe(true)
  })

  it('多台 host 共用默认端口：近路认给端口上真正应答的那台', async () => {
    // 实测形状：hub 注册表 mba 与 mbp 都报 port 8765（各自机器上的默认端口），
    // 浏览器在 mbp 上。按「候选 hostId 期待应答者」的旧逻辑，8765 被列表首位的
    // mba 认领 → 应答者 mbp 被判不匹配 → 一台也探不到 → 全程 hub 中继。
    const t = makeTransport()
    t.setConnectionMode('hub', 'https://hub.example')
    const probed = stubLocalPorts({ 8765: hostBody('mbp') })
    const id = await t.discoverLocalHost([
      { hostId: 'mba', port: 8765, online: true },
      { hostId: 'mbp', port: 8765, online: true },
    ])
    expect(probed).toEqual([8765])
    expect(id).toBe('mbp')
    expect(t.getLocalRoute('mbp')?.base).toBe('http://127.0.0.1:8765')
    expect(t.getLocalRoute('mba')).toBeNull()
    // 旧访问器（store 的挑选链与 TopBar 兼容用）指向同一条近路
    expect(t.getLocalHostId()).toBe('mbp')
    expect(t.getLocalBase()).toBe('http://127.0.0.1:8765')
  })

  it('同机多台 host（各自端口）全部登记近路，不止第一条', async () => {
    const t = makeTransport()
    stubEventSource()
    t.setConnectionMode('hub', 'https://hub.example')
    stubLocalPorts({ 8765: hostBody('a'), 8766: hostBody('b') })
    await t.discoverLocalHost([
      { hostId: 'a', port: 8765, online: true },
      { hostId: 'b', port: 8766, online: true },
    ])
    t.setHost('b')
    expect(t.isLocalDirect()).toBe(true)
    expect(t.apiUrl('/api/sessions')).toBe('http://127.0.0.1:8766/api/sessions')
    expect(sseInstances.at(-1)?.url).toBe('http://127.0.0.1:8766/events')
    t.setHost('a')
    expect(t.apiUrl('/api/sessions')).toBe('http://127.0.0.1:8765/api/sessions')
    // 两台 host 都能本机直连：切 host 必须把 SSE 一起换绑到新 host 的端口。
    expect(sseInstances.at(-1)?.url).toBe('http://127.0.0.1:8765/events')
    t.setHost('remote')
    expect(t.isLocalDirect()).toBe(false)
    expect(t.apiUrl('/api/sessions')).toBe('https://hub.example/api/sessions?host=remote')
  })

  it('切到另一台本机直连 host 后，直播事件从新 host 的 SSE 送达', async () => {
    const t = makeTransport()
    stubEventSource()
    t.setConnectionMode('hub', 'https://hub.example')
    stubLocalPorts({ 8765: hostBody('a'), 8766: hostBody('b') })
    await t.discoverLocalHost([
      { hostId: 'a', port: 8765, online: true },
      { hostId: 'b', port: 8766, online: true },
    ])
    const seen: Array<{ hostId?: string; text?: string }> = []
    t.onEvent((ev) => seen.push(ev as { hostId?: string; text?: string }))
    t.setHost('a')
    const a = sseInstances.at(-1)!
    a.self.onmessage?.({
      data: JSON.stringify({ type: 'chunk', hostId: 'a', seq: 1, text: 'a1' }),
    } as MessageEvent)
    expect(seen.map((e) => e.text)).toEqual(['a1'])

    t.setHost('b')
    const b = sseInstances.at(-1)!
    expect(b.url).toBe('http://127.0.0.1:8766/events')
    b.self.onmessage?.({
      data: JSON.stringify({ type: 'chunk', hostId: 'b', seq: 1, text: 'b1' }),
    } as MessageEvent)
    expect(seen.map((e) => e.text)).toEqual(['a1', 'b1'])
    // 旧 A 流的迟到帧不能再进当前视图。
    a.self.onmessage?.({
      data: JSON.stringify({ type: 'chunk', hostId: 'a', seq: 2, text: 'a2' }),
    } as MessageEvent)
    expect(seen.map((e) => e.text)).toEqual(['a1', 'b1'])
  })

  it('端口上应答的 host 不在 hub 注册表里则不绑', async () => {
    const t = makeTransport()
    t.setConnectionMode('hub', 'https://hub.example')
    stubLocalPorts({ 8765: hostBody('stranger') })
    const id = await t.discoverLocalHost([{ hostId: 'mba', port: 8765 }])
    expect(id).toBeNull()
    expect(t.getLocalRoute('stranger')).toBeNull()
  })

  it('已验证的端口不再重复探测；探不到的端口进重试冷却', async () => {
    const t = makeTransport()
    t.setConnectionMode('hub', 'https://hub.example')
    const probed = stubLocalPorts({ 8765: hostBody('mba') })
    const hosts = [
      { hostId: 'mba', port: 8765, online: true },
      { hostId: 'ghost', port: 9999, online: true },
    ]
    await t.discoverLocalHost(hosts)
    expect(probed).toEqual([8765, 9999])
    // hosts_changed 反复驱动：命中的 8765 与刚失败的 9999 都不再探
    await t.discoverLocalHost(hosts)
    expect(probed).toEqual([8765, 9999])
    expect(t.getLocalHostId()).toBe('mba')
  })

  it('hub 未下发端口时不探默认端口', async () => {
    const t = makeTransport()
    t.setConnectionMode('hub', 'https://hub.example')
    const probed = stubLocalPorts({ 8765: hostBody('old-host') })
    const id = await t.discoverLocalHost([{ hostId: 'old-host', online: true }])
    expect(probed).toEqual([])
    expect(id).toBeNull()
  })

  it('host 换了端口：作废旧近路并重探新端口', async () => {
    const t = makeTransport()
    stubEventSource()
    t.setConnectionMode('hub', 'https://hub.example')
    const probed = stubLocalPorts({ 8765: hostBody('mba'), 9001: hostBody('mba') })
    await t.discoverLocalHost([{ hostId: 'mba', port: 8765 }])
    t.setHost('mba')
    expect(t.apiUrl('/api/sessions')).toBe('http://127.0.0.1:8765/api/sessions')
    // hub 心跳把端口更新成 9001（PORT 改了 / 重启换端口）
    await t.discoverLocalHost([{ hostId: 'mba', port: 9001 }])
    expect(probed).toEqual([8765, 9001])
    expect(t.getLocalRoute('mba')?.base).toBe('http://127.0.0.1:9001')
    expect(t.apiUrl('/api/sessions')).toBe('http://127.0.0.1:9001/api/sessions')
    // 端口变了也要换绑 SSE，不能继续读旧端口。
    expect(sseInstances.at(-1)?.url).toBe('http://127.0.0.1:9001/events')
  })

  it('端口被别的 host 接管：旧近路作废，回落 hub 中继', async () => {
    const t = makeTransport()
    stubEventSource()
    t.setConnectionMode('hub', 'https://hub.example')
    // mba 原来在 8765；现在 8765 上应答的是别人（mbp 重启后占了这台机器的端口）
    const probed = stubLocalPorts({ 8765: hostBody('mbp') })
    await t.discoverLocalHost([
      { hostId: 'mba', port: 8765 },
      { hostId: 'mbp', port: 8765 },
    ])
    expect(t.getLocalRoute('mba')).toBeNull()
    t.setHost('mba')
    // 选中 mba 时定点探测：8765 应答的不是 mba → 不建近路，走 hub 中继
    await t.verifyLocalRoute('mba')
    expect(probed).toEqual([8765, 8765])
    expect(t.isLocalDirect()).toBe(false)
    expect(t.apiUrl('/api/sessions')).toBe('https://hub.example/api/sessions?host=mba')
  })

  async function sharedPortTransport() {
    const t = new LocalTransport('', 'hub-key')
    stubEventSource()
    t.setConnectionMode('hub', 'https://hub.example')
    stubLocalPorts({ 8765: hostBody('a') })
    await t.discoverLocalHost([{ hostId: 'a', port: 8765 }, { hostId: 'b', port: 8765 }])
    return t
  }

  function holdProbe() {
    let release!: (response: Response) => void
    const response = new Promise<Response>(resolve => { release = resolve })
    const fetch = vi.fn((_url: string, _init?: RequestInit) => response)
    vi.stubGlobal('fetch', fetch)
    return { fetch, release }
  }

  it('显式中继不探测本机端口，切回直连则等待身份确认', async () => {
    const t = await sharedPortTransport()
    const probe = holdProbe()
    t.setRouteChoice('b', 'relay')
    await t.setHost('b')
    await t.verifyLocalRoute('b')
    expect(probe.fetch).not.toHaveBeenCalled()
    expect(t.apiUrl('/api/status')).toBe('https://hub.example/api/status?host=b')

    t.setRouteChoice('b', 'direct')
    let ready = false
    const selected = t.setHost('b').then(() => { ready = true })
    await Promise.resolve()
    expect(ready).toBe(false)
    expect(probe.fetch).toHaveBeenCalledOnce()
    probe.release(Response.json(hostBody('b')))
    await selected
    expect(t.apiUrl('/api/status')).toBe('http://127.0.0.1:8765/api/status')
  })

  it('端口归属未知时等候复验，首批请求可以走刚确认的本机直连', async () => {
    const t = makeTransport()
    stubEventSource()
    t.setConnectionMode('hub', 'https://hub.example')
    stubLocalPorts({ 8765: hostBody('unregistered') })
    await t.discoverLocalHost([{ hostId: 'b', port: 8765 }])
    const probe = holdProbe()
    const selected = t.setHost('b').then(() => t.apiUrl('/api/status'))
    await Promise.resolve()
    probe.release(Response.json(hostBody('b')))
    expect(await selected).toBe('http://127.0.0.1:8765/api/status')
  })

  it('共享端口易主后先撤销旧近路，验证新钥匙后才直连', async () => {
    const t = await sharedPortTransport()
    const probe = holdProbe()
    await t.setHost('b')
    expect(t.apiUrl('/api/status')).toBe('https://hub.example/api/status?host=b')
    const verified = t.verifyLocalRoute('b')
    const auth = holdProbe()
    probe.release(Response.json(hostBody('b', true)))
    await vi.waitFor(() => expect(auth.fetch).toHaveBeenCalledOnce())
    expect(t.getLocalRoute('a')).toBeNull()
    expect(t.activeRouteFor('b')).toBe('pending')
    expect(sseInstances).toHaveLength(0)
    auth.release(Response.json({ hostId: 'b' }))
    await verified
    expect(t.activeRouteFor('b')).toBe('direct')
    expect(sseInstances.at(-1)?.url).toContain('127.0.0.1:8765/events')
  })

  it.each(['switch', 'disconnect', 'guest'])('后台身份结果在 %s 后作废，禁止发出钥匙探测', async change => {
    const t = await sharedPortTransport()
    const probe = holdProbe()
    await t.setHost('b')
    const verified = t.verifyLocalRoute('b')
    if (change === 'switch') await t.setHost('other')
    if (change === 'disconnect') t.disconnect()
    if (change === 'guest') {
      t.setGuestMode({ role: 'guest', guest: { id: 'g', label: '', expiresAt: 0 }, sessions: [{ hostId: 'b', sessionId: 's' }] })
    }
    probe.release(Response.json(hostBody('b', true)))
    await verified
    expect(probe.fetch).toHaveBeenCalledOnce()
    expect(t.getLocalRoute('b')).toBeNull()
    expect(sseInstances).toHaveLength(0)
  })

  it('切走再回来时，旧探测不能覆盖或释放新一轮探测', async () => {
    const t = await sharedPortTransport()
    const first = holdProbe()
    await t.setHost('b')
    const old = t.verifyLocalRoute('b')
    await t.setHost('other')
    const next = holdProbe()
    await t.setHost('b')
    const fresh = t.verifyLocalRoute('b')
    first.release(Response.json(hostBody('b')))
    await old
    expect(t.activeRouteFor('b')).toBe('relay')
    expect(t.verifyLocalRoute('b')).toBe(fresh)
    next.release(Response.json(hostBody('a')))
    await fresh
    expect(t.activeRouteFor('b')).toBe('relay')
    expect(next.fetch).toHaveBeenCalledOnce()
    expect(sseInstances).toHaveLength(0)
  })

  it('后台钥匙验证迟于 disconnect 返回时，不能重新打开本机 SSE', async () => {
    const t = await sharedPortTransport()
    const probe = holdProbe()
    await t.setHost('b')
    const verified = t.verifyLocalRoute('b')
    const auth = holdProbe()
    probe.release(Response.json(hostBody('b', true)))
    await vi.waitFor(() => expect(auth.fetch).toHaveBeenCalledOnce())
    t.disconnect()
    auth.release(Response.json({ hostId: 'b' }))
    await verified
    expect(t.activeRouteFor('b')).toBe('pending')
    expect(sseInstances).toHaveLength(0)
  })

  it('verifyLocalRoute：切 host 时只探它那一个端口，且身份必须逐字匹配', async () => {
    const t = makeTransport()
    stubEventSource()
    t.setConnectionMode('hub', 'https://hub.example')
    const probed = stubLocalPorts({ 8765: hostBody('mba'), 8766: hostBody('other') })
    await t.discoverLocalHost([
      { hostId: 'mba', port: 8765 },
      { hostId: 'mbp', port: 8766 },
    ])
    expect(t.getLocalRoute('mbp')).toBeNull()
    t.setHost('mbp')
    await t.verifyLocalRoute('mbp')
    // 只为 mbp 探了 8766（应答者是 other → 不是它，不建近路）
    expect(probed).toEqual([8765, 8766, 8766])
    expect(t.isLocalDirect()).toBe(false)
    // 已验证的 mba 再切回去不产生任何探测
    t.setHost('mba')
    await t.verifyLocalRoute('mba')
    expect(probed).toEqual([8765, 8766, 8766])
    expect(t.isLocalDirect()).toBe(true)
  })

  it('近路 host 从注册表消失（unpair）：近路随之作废', async () => {
    const t = makeTransport()
    stubEventSource()
    t.setConnectionMode('hub', 'https://hub.example')
    stubLocalPorts({ 8765: hostBody('mba') })
    await t.discoverLocalHost([{ hostId: 'mba', port: 8765 }])
    t.setHost('mba')
    expect(t.isLocalDirect()).toBe(true)
    await t.discoverLocalHost([{ hostId: 'mbp', port: 8765 }])
    expect(t.getLocalRoute('mba')).toBeNull()
  })

  it('无参 discoverLocalHost 吃注册表交接快照，不再多问一次 hub /api/hosts', async () => {
    const t = makeTransport()
    stubEventSource()
    t.setConnectionMode('hub', 'https://hub.example')
    // detectMode / probeAccess 刚问过的那个 URL 的同一份应答
    rememberHostRegistry('https://hub.example/api/hosts', {
      hosts: [{ hostId: 'mba', hostName: 'mba', online: true, port: 8765 }],
    })
    const asked: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo) => {
        const url = String(input)
        asked.push(url)
        if (url.includes('127.0.0.1:8765/api/hosts')) {
          return new Response(JSON.stringify(hostBody('mba')), { status: 200 })
        }
        return new Response(JSON.stringify({ hosts: [] }), { status: 200 })
      }),
    )
    expect(await t.discoverLocalHost()).toBe('mba')
    expect(asked.filter((u) => u === 'https://hub.example/api/hosts')).toHaveLength(0)
    expect(asked.some((u) => u.includes('127.0.0.1:8765'))).toBe(true)
    expect(t.getLocalRoute('mba')?.base).toBe('http://127.0.0.1:8765')
  })

  it('端口探不到（浏览器拒绝本地网络访问 / 无服务）→ 冷却期内不再撞第二次', async () => {
    const t = makeTransport()
    stubEventSource()
    t.setConnectionMode('hub', 'https://hub.example')
    const probed: number[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo) => {
        const url = String(input)
        const m = /^http:\/\/127\.0\.0\.1:(\d+)\/api\/hosts$/.exec(url)
        if (m) {
          probed.push(Number(m[1]))
          throw new TypeError('Failed to fetch')
        }
        return new Response(
          JSON.stringify({
            hosts: [
              { hostId: 'mba', hostName: 'mba', online: true, port: 8765 },
              { hostId: 'mbp', hostName: 'mbp', online: true, port: 8767 },
            ],
          }),
          { status: 200 },
        )
      }),
    )
    await t.discoverLocalHost([
      { hostId: 'mba', port: 8765, online: true },
      { hostId: 'mbp', port: 8767, online: true },
    ])
    expect(probed).toEqual([8765, 8767])
    t.setHost('mba')
    await t.verifyLocalRoute('mba')
    // 两个端口都刚探不到 → 进冷却，切 host 的定点验证不再撞
    expect(probed).toEqual([8765, 8767])
    expect(t.isLocalDirect()).toBe(false)
    expect(t.apiUrl('/api/sessions')).toBe('https://hub.example/api/sessions?host=mba')
    t.setHost('mbp')
    await t.verifyLocalRoute('mbp')
    expect(probed).toEqual([8765, 8767])
    expect(t.isLocalDirect()).toBe(false)
  })
})

/**
 * 部署版前端与 hub 同源（detectMode 给出 hubUrl: ''，apiBase() 回落到
 * base）。此时 base 必须一直是 hub 的 origin：本机近路只能写在 localBase
 * 上，否则 listHosts 会打到 capri-host（它永远只报自己一个 host），host
 * 列表塌成一台、也切不到 Hub 中继的节点。
 */
describe('本机近路与 hub base 隔离（同源部署）', () => {
  const HUB_HOSTS = [
    { hostId: 'mba', hostName: 'MBA', online: true, local: false, port: 8765 },
    { hostId: 'vps', hostName: 'VPS', online: true, local: false, port: 0 },
  ]

  type HubRpc = {
    listHosts(): Promise<{ hosts: Array<{ hostId: string }>; defaultHostId?: string }>
  }
  function makeHubTransport(base = '', token = ''): LocalTransport & HubRpc {
    return new LocalTransport(base, token) as LocalTransport & HubRpc
  }

  function stub(hubHosts: unknown[]) {
    const calls: Array<{ url: string; auth: string | null }> = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        calls.push({
          url,
          auth: new Headers(init?.headers).get('Authorization'),
        })
        if (url === 'http://127.0.0.1:8765/api/hosts') {
          return new Response(
            JSON.stringify({
              hosts: [{ hostId: 'mba', hostName: 'MBA', local: true, online: true }],
            }),
            { status: 200 },
          )
        }
        return new Response(JSON.stringify({ hosts: hubHosts }), { status: 200 })
      }),
    )
    return calls
  }

  /** jsdom 无 EventSource：记下每条本机 SSE 的 URL 供断言。 */
  let sseUrls: string[] = []
  let wsUrls: string[] = []
  beforeEach(() => {
    sseUrls = []
    wsUrls = []
    vi.stubGlobal(
      'EventSource',
      class {
        static readonly OPEN = 1
        readyState = 1
        onopen: (() => void) | null = null
        onmessage: ((m: MessageEvent) => void) | null = null
        onerror: (() => void) | null = null
        constructor(url: string) {
          sseUrls.push(url)
        }
        close() {}
      },
    )
    vi.stubGlobal(
      'WebSocket',
      class {
        static readonly OPEN = 1
        readyState = 1
        binaryType = 'blob'
        onopen: (() => void) | null = null
        onmessage: ((m: MessageEvent) => void) | null = null
        onclose: (() => void) | null = null
        onerror: (() => void) | null = null
        constructor(url: string) {
          wsUrls.push(url)
        }
        close() {}
        send() {}
      },
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  it('发现近路后 hub 级请求仍打 hub，只有选中本机才走 127.0.0.1', async () => {
    const t = makeHubTransport()
    t.setConnectionMode('hub', '')
    const calls = stub(HUB_HOSTS)
    const id = await t.discoverLocalHost(HUB_HOSTS)
    expect(id).toBe('mba')
    expect(t.getLocalBase()).toBe('http://127.0.0.1:8765')

    // 注册表来自 hub：两台都在（本机应答只有一台，pre-fix 会塌成 ['mba']）。
    const { hosts } = await t.listHosts()
    expect(hosts.map((h) => h.hostId)).toEqual(['mba', 'vps'])
    expect(calls[calls.length - 1]?.url).toBe('/api/hosts')

    t.setHost('mba')
    expect(t.apiUrl('/api/sessions')).toBe('http://127.0.0.1:8765/api/sessions')
    // 本机 SSE 近路同样落在 127.0.0.1
    expect(sseUrls).toContain('http://127.0.0.1:8765/events')
    t.setHost('vps')
    expect(t.apiUrl('/api/sessions')).toBe('/api/sessions?host=vps')
    // hub 的 live WS 必须连 hub，不能被本机近路顶掉（否则远程 host 永不推送）
    t.connect()
    await new Promise((r) => setTimeout(r, 0)) // connectWS 换 ticket 后才建连
    expect(wsUrls).toHaveLength(1)
    expect(wsUrls[0]).toMatch(/^ws:\/\/[^/]+\/ws\/fe/)
    t.disconnect()
  })

  it('hub 需要密钥、本机开放：近路请求剥 Bearer，hub 级请求照带', async () => {
    const t = makeHubTransport('', 'hub-secret')
    t.setConnectionMode('hub', '')
    const calls = stub(HUB_HOSTS)
    await t.discoverLocalHost(HUB_HOSTS)
    t.setHost('mba')
    await t.apiFetch('/api/sessions')
    await t.listHosts()
    const local = calls.find((c) => c.url === 'http://127.0.0.1:8765/api/sessions')
    const hub = calls[calls.length - 1]
    expect(local?.auth).toBeNull()
    expect(hub?.url).toBe('/api/hosts')
    expect(hub?.auth).toBe('Bearer hub-secret')
  })

  it('切回 local 模式后近路不再生效（回落到页面 origin）', async () => {
    const t = makeHubTransport()
    t.setConnectionMode('hub', '')
    stub(HUB_HOSTS)
    await t.discoverLocalHost(HUB_HOSTS)
    t.setHost('mba')
    t.setConnectionMode('local', '')
    expect(t.apiUrl('/api/sessions')).toBe('/api/sessions')
  })
})

/** hub 分流：页面把选中 host 告诉 hub（?host= + 运行时 subscribe 帧），
 * hub 就只推这台的事件。测试面是 transport 与 hub 的握手：URL 参数、
 * subscribe 帧、subscribed 回执的水位对齐、以及别的 host 的 resync 不再
 * 污染本 host 的序号。 */
describe('hub 按 host 分流（/ws/fe ?host= + subscribe）', () => {
  type SeqProbe = {
    seq: { watermark(hostId: string): number }
    gen: number
    acceptSequencedEvent(ev: unknown, gen: number): void
  }
  const probe = (t: unknown) => t as SeqProbe

  /** jsdom 没有 WebSocket：记下每个实例（含 send 与 url），供手工喂帧。 */
  class FakeWS {
    static readonly CONNECTING = 0
    static readonly OPEN = 1
    static readonly CLOSING = 2
    static readonly CLOSED = 3
    readyState = 1
    binaryType = 'blob'
    onopen: (() => void) | null = null
    onmessage: ((m: MessageEvent) => void) | null = null
    onclose: (() => void) | null = null
    onerror: (() => void) | null = null
    sent: string[] = []
    url = ''
    instances: FakeWS[] = []
    constructor(url: string, instances: FakeWS[]) {
      this.url = url
      this.instances = instances
      instances.push(this)
    }
    send(data: string) {
      this.sent.push(data)
    }
    close() {
      this.readyState = 3
    }
  }

  let instances: FakeWS[] = []
  let fetchUrls: string[] = []

  beforeEach(() => {
    instances = []
    fetchUrls = []
    vi.stubGlobal('EventSource', class {
      static readonly OPEN = 1
      readyState = 1
      onopen: (() => void) | null = null
      onmessage: ((m: MessageEvent) => void) | null = null
      onerror: (() => void) | null = null
      constructor(_url: string) {}
      close() {}
    })
    vi.stubGlobal(
      'WebSocket',
      class extends FakeWS {
        constructor(url: string) {
          super(url, instances)
        }
      },
    )
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input)
        fetchUrls.push(url)
        if (url.endsWith('/api/ws-ticket')) {
          return new Response(JSON.stringify({ ok: true, ticket: 'tk' }), { status: 200 })
        }
        return new Response(JSON.stringify({ ok: true, events: [] }), { status: 200 })
      }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  const flush = async () => {
    for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0))
  }

  /** 建一条 hub 模式的活连接（connect → ticket → onopen）。 */
  async function openHub(hostId: string | null) {
    const t = new LocalTransport('', 'hub-secret')
    t.setConnectionMode('hub', 'https://hub.example')
    if (hostId) t.setHost(hostId)
    t.connect()
    await flush()
    const ws = instances[instances.length - 1]
    ws.onopen?.()
    return { t, ws }
  }

  const frame = (ws: FakeWS, data: unknown) =>
    ws.onmessage?.({ data: JSON.stringify(data) } as MessageEvent)

  it('建连时把选中 host 写进 ?host=', async () => {
    await openHub('A')
    const u = new URL(instances[0].url)
    expect(u.searchParams.get('host')).toBe('A')
  })

  it('还没选中 host 时不带 host 参数（旧行为：hub 全推）', async () => {
    await openHub(null)
    const u = new URL(instances[0].url)
    expect(u.searchParams.has('host')).toBe(false)
  })

  it('握手中换 Host 后先切订阅，再声明同名会话', async () => {
    const transport = new LocalTransport('', 'hub-secret')
    transport.setConnectionMode('hub', 'https://hub.example')
    await transport.setHost('A')
    transport.connect()
    await flush()
    const socket = instances[0]
    socket.readyState = FakeWS.CONNECTING
    await transport.setHost('B')
    transport.reportViewingSession('shared')
    socket.readyState = FakeWS.OPEN
    socket.onopen?.()
    expect(socket.sent.map(frame => JSON.parse(frame))).toEqual([
      { v: 1, type: 'subscribe', host: 'B' },
      { v: 1, type: 'viewing', host: 'B', session: 'shared' },
      { v: 1, type: 'presence', active: expect.any(Boolean) },
    ])
    transport.disconnect()
  })

  it('切 host 在活连接上发 subscribe 帧，不重连', async () => {
    const { t, ws } = await openHub('A')
    const before = instances.length
    t.setHost('B')
    await flush()
    expect(instances).toHaveLength(before) // 没有新连接
    const sub = ws.sent.map((s) => JSON.parse(s) as Record<string, unknown>)
    expect(sub).toContainEqual({ v: 1, type: 'subscribe', host: 'B' })
  })

  it('还没选中 host 时落回上次选中的持久值（建连即过滤，不留全推窗口）', async () => {
    localStorage.setItem('capri-fe.host', 'A')
    await openHub(null)
    const u = new URL(instances[0].url)
    expect(u.searchParams.get('host')).toBe('A')
  })

  it('切到从未看过的 host：首条事件不得按 after=0 整段补拉（回执晚到也成立）', async () => {
    const { t, ws } = await openHub('A')
    t.setHost('B')
    await flush()
    fetchUrls.length = 0
    // subscribed 回执还没到，B 的第一条 live 事件先到了
    frame(ws, { v: 1, type: 'events', events: [{ type: 'chunk', hostId: 'B', seq: 900 }] })
    await flush()
    expect(fetchUrls.filter((u) => u.includes('/api/events'))).toEqual([])
    const seen: unknown[] = []
    t.onEvent((ev) => seen.push(ev))
    frame(ws, { v: 1, type: 'events', events: [{ type: 'chunk', hostId: 'B', seq: 901 }] })
    await flush()
    expect(seen).toHaveLength(1)
  })

  it('subscribed 回执（水位 0）只对齐序号，绝不 from=0 整段补拉', async () => {
    const { t, ws } = await openHub('A')
    fetchUrls.length = 0
    frame(ws, { v: 1, type: 'subscribed', host: 'A', seq: 114020 })
    await flush()
    expect(fetchUrls.filter((u) => u.includes('/api/events'))).toEqual([])
    expect(probe(t).seq.watermark('A')).toBe(114020)
    // 对齐之后该 host 的真实事件照常放出，不再触发整段补拉
    const seen: unknown[] = []
    t.onEvent((ev) => seen.push(ev))
    frame(ws, { v: 1, type: 'events', events: [{ type: 'chunk', hostId: 'A', seq: 114021 }] })
    await flush()
    expect(seen).toHaveLength(1)
    expect(fetchUrls.filter((u) => u.includes('/api/events'))).toEqual([])
  })

  it('subscribed 报的水位高于本地才是真缺口，按 after=本地水位 补拉', async () => {
    const { t, ws } = await openHub('A')
    // 连续放出 seq 1..5，本地水位才真的停在 5
    frame(ws, {
      v: 1,
      type: 'events',
      events: [1, 2, 3, 4, 5].map((seq) => ({ type: 'chunk', hostId: 'A', seq })),
    })
    await flush()
    expect(probe(t).seq.watermark('A')).toBe(5)
    fetchUrls.length = 0
    frame(ws, { v: 1, type: 'subscribed', host: 'A', seq: 8 })
    await flush()
    expect(fetchUrls.filter((u) => u.includes('/api/events'))).toEqual([
      'https://hub.example/api/events?host=A&after=5',
    ])
  })

  it('subscribed 回执只认当前选中 host（快点选时旧回执不得污染新 host）', async () => {
    const { t, ws } = await openHub('A')
    frame(ws, { v: 1, type: 'subscribed', host: 'B', seq: 500 })
    await flush()
    expect(probe(t).seq.watermark('B')).toBe(0)
    expect(probe(t).seq.watermark('A')).toBe(0)
  })

  it('别的 host 的 resync 不再顶本 host 水位（旧 hub 无 hostId 时照旧生效）', async () => {
    const { t, ws } = await openHub('A')
    const seen: Array<Record<string, unknown>> = []
    t.onEvent((ev) => seen.push(ev as Record<string, unknown>))
    for (const s of [1, 2, 3]) {
      frame(ws, { v: 1, type: 'events', events: [{ type: 'chunk', hostId: 'A', seq: s }] })
    }
    await flush()
    // 新 hub：resync 带 hostId=B（B 的慢消费风暴），与 A 无关
    frame(ws, { v: 1, type: 'events', events: [{ type: 'resync', fromSeq: 9000, hostId: 'B' }] })
    await flush()
    expect(probe(t).seq.watermark('A')).toBe(3)
    expect(seen.filter((e) => e.type === 'resync')).toEqual([])
    // A 的后续事件照常放出（回归点：曾经被静默丢掉）
    frame(ws, { v: 1, type: 'events', events: [{ type: 'chunk', hostId: 'A', seq: 4 }] })
    await flush()
    expect(seen.filter((e) => e.hostId === 'A')).toHaveLength(4)

    // 旧 hub：无 hostId 的 resync 只能按原语义当本 host 的信号
    frame(ws, { v: 1, type: 'events', events: [{ type: 'resync', fromSeq: 9000 }] })
    await flush()
    expect(probe(t).seq.watermark('A')).toBe(8999)
    expect(seen.filter((e) => e.type === 'resync')).toHaveLength(1)
  })

  it('未选中 host 时（老 hub 不分流 / 首屏窗口）别的 host 事件不得进排序引擎', async () => {
    localStorage.clear()
    const { t, ws } = await openHub(null)
    const seen: unknown[] = []
    t.onEvent((ev) => seen.push(ev))
    await flush()
    fetchUrls.length = 0
    frame(ws, {
      v: 1,
      type: 'events',
      events: [
        { type: 'chunk', hostId: 'B', seq: 900 },
        { type: 'resync', fromSeq: 4000, hostId: 'B' },
      ],
    })
    await flush()
    // 既不送达，也不为 B 打一发 after=0 的整段补拉
    expect(seen).toEqual([])
    expect(fetchUrls.filter((u) => u.includes('/api/events'))).toEqual([])
    expect(probe(t).seq.watermark('B')).toBe(0)
  })

  it('非选中 host 的事件仍被客户端过滤掉（老 hub 不分流时的兜底）', async () => {
    const { t, ws } = await openHub('A')
    const seen: unknown[] = []
    t.onEvent((ev) => seen.push(ev))
    frame(ws, {
      v: 1,
      type: 'events',
      events: [
        { type: 'chunk', hostId: 'B', seq: 1 },
        { type: 'chunk', hostId: 'A', seq: 1 },
      ],
    })
    await flush()
    expect(seen).toHaveLength(1)
    expect((seen[0] as { hostId?: string }).hostId).toBe('A')
  })
})

/** 访客模式：传输层恒走 hub 中继、WS 带 session、事件绕过排序引擎。 */
describe('访客模式传输面', () => {
  class GuestWS {
    static readonly CONNECTING = 0
    static readonly OPEN = 1
    static readonly CLOSING = 2
    static readonly CLOSED = 3
    readyState = 1
    binaryType = 'blob'
    onopen: (() => void) | null = null
    onmessage: ((m: MessageEvent) => void) | null = null
    onclose: (() => void) | null = null
    onerror: (() => void) | null = null
    sent: string[] = []
    url = ''
    constructor(url: string) {
      this.url = url
    }
    send(data: string) {
      this.sent.push(data)
    }
    close() {
      this.readyState = 3
    }
  }

  let instances: GuestWS[] = []
  let fetchUrls: string[] = []
  let fetchInits: Array<RequestInit | undefined> = []

  const guestIdentity = {
    role: 'guest' as const,
    guest: { id: 'g_1', label: '给小王', expiresAt: 0 },
    sessions: [
      { hostId: 'h1', hostName: 'H1', sessionId: 's1', cwd: '/w1', title: 'one' },
      { hostId: 'h2', hostName: 'H2', sessionId: 's2', cwd: '/w2', title: 'two' },
    ],
  }

  beforeEach(() => {
    instances = []
    fetchUrls = []
    fetchInits = []
    vi.stubGlobal('EventSource', class {
      static readonly OPEN = 1
      readyState = 1
      onopen: (() => void) | null = null
      onmessage: ((m: MessageEvent) => void) | null = null
      onerror: (() => void) | null = null
      constructor(_url: string) {}
      close() {}
    })
    vi.stubGlobal(
      'WebSocket',
      class extends GuestWS {
        constructor(url: string) {
          super(url)
          instances.push(this)
        }
      },
    )
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input)
        fetchUrls.push(url)
        fetchInits.push(init)
        if (url.endsWith('/api/ws-ticket')) {
          return new Response(JSON.stringify({ ok: true, ticket: 'tk', role: 'guest' }), {
            status: 200,
          })
        }
        return new Response(JSON.stringify({ ok: true, events: [] }), { status: 200 })
      }),
    )
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  const flush = async () => {
    for (let i = 0; i < 8; i++) await new Promise((r) => setTimeout(r, 0))
  }

  function guestTransport() {
    const t = new LocalTransport('', 'g_guest_token')
    t.setConnectionMode('hub', 'https://hub.example')
    t.setGuestMode(guestIdentity)
    return t
  }

  it('setGuestMode 把选中 host 夹到白名单第一条', () => {
    const t = guestTransport()
    expect(t.isGuest()).toBe(true)
    expect(t.getHost()).toBe('h1')
  })

  it('URL 恒为 hub 中继 + ?host=<选中 host>，即使本机有近路也不走近路', () => {
    const t = guestTransport()
    // 伪造一条本机近路：访客也必须无视它
    ;(t as unknown as { localRoutes: Map<string, unknown> }).localRoutes.set('h1', {
      base: 'http://127.0.0.1:8765',
      port: 8765,
      authRequired: false,
      probe: 'open',
    })
    expect(t.isLocalDirect()).toBe(false)
    // 带 ?session= 让 hub 把 /api/status 钉到访客正在看的会话
    expect(t.apiUrl('/api/session-updates')).toBe(
      'https://hub.example/api/session-updates?host=h1&session=s1',
    )
    t.setHost('h2')
    expect(t.apiUrl('/api/session-updates')).toBe(
      'https://hub.example/api/session-updates?host=h2&session=s1',
    )
  })

  it('discoverLocalHost / verifyLocalRoute / probeLocalRoute 直接短路（不撞本机端口）', async () => {
    const t = guestTransport()
    expect(await t.discoverLocalHost()).toBeNull()
    await t.verifyLocalRoute('h1')
    expect(await t.probeLocalRoute('h1')).toBe('rejected')
    expect(fetchUrls.filter((u) => u.includes('127.0.0.1'))).toEqual([])
  })

  it('WS 建连带 ?host= 与 ?session=，切换会话发带 session 的 subscribe 帧', async () => {
    const t = guestTransport()
    t.connect()
    await flush()
    const ws = instances[instances.length - 1]
    expect(ws).toBeTruthy()
    const u = new URL(ws.url)
    expect(u.searchParams.get('host')).toBe('h1')
    expect(u.searchParams.get('session')).toBe('s1')

    ws.onopen?.()
    t.sendGuestSubscribe('h2', 's2')
    const frames = ws.sent.map((s) => JSON.parse(s) as Record<string, unknown>)
    expect(frames).toContainEqual({ v: 1, type: 'subscribe', host: 'h2', session: 's2' })
    // 换 host 后没有新建连接（同一 WS 改订阅）
    expect(instances).toHaveLength(1)
  })

  it('events 直接 emit，不排序、不补拉（seq 不连续也不堵）', async () => {
    const t = guestTransport()
    t.connect()
    await flush()
    const ws = instances[instances.length - 1]
    ws.onopen?.()
    const seen: Array<{ type: string; text?: string }> = []
    t.onEvent((ev) => seen.push(ev as { type: string; text?: string }))
    fetchUrls.length = 0

    // seq 从 900 跳到 905：按排序引擎会等待前驱，访客必须直接收到
    ws.onmessage?.({
      data: JSON.stringify({
        v: 1,
        type: 'events',
        events: [
          { type: 'chunk', hostId: 'h1', sessionId: 's1', seq: 900, text: 'a' },
          { type: 'chunk', hostId: 'h1', sessionId: 's1', seq: 905, text: 'b' },
        ],
      }),
    } as MessageEvent)
    await flush()

    expect(seen.map((e) => e.text)).toEqual(['a', 'b'])
    expect(fetchUrls.filter((u) => u.includes('/api/events'))).toEqual([])
  })

  it('退出访客：切回管理员槽，访客槽原样保留', async () => {
    const t = guestTransport()
    expect(t.getAccessToken()).toBe('g_guest_token')
    t.exitGuestMode()
    expect(t.isGuest()).toBe(false)
    // 那把访客令牌是构造时塞进「门禁」的，归位后进了访客槽（老版本把这把
    // 存在 hub 槽），管理员槽为空 → 门禁那把为空，由 App 回登录界面。
    expect(t.getAccessToken()).toBe('')
    expect(localStorage.getItem('capri-fe.token')).toBeNull()
    expect(loadGuestToken()).toBe('g_guest_token')
  })

  it('访客守卫：getGuestIdentity 返回当前身份（store 渲染只读壳的依据）', () => {
    const t = guestTransport()
    expect(t.getGuestIdentity()?.guest.label).toBe('给小王')
    t.setGuestMode(null)
    expect(t.isGuest()).toBe(false)
    expect(t.getGuestIdentity()).toBeNull()
  })

/** 在线订阅者面板：管理员页面把「正在看哪个会话」上报给 hub（纯台账，
 * 不改事件过滤；访客走带白名单校验的 subscribe 帧，不重复上报）。 */
describe('订阅者面板的会话上报（viewing 帧）', () => {
  beforeEach(() => {
    instances.length = 0
  })

  it('管理员连接：会话变化发 viewing 帧，切 host 时清空/重报，重连后补报', async () => {
    const t = new LocalTransport('', 'hub-secret')
    t.setConnectionMode('hub', 'https://hub.example')
    t.setHost('A')
    t.connect()
    await flush()
    const ws = instances[instances.length - 1]
    ws.onopen?.()
    const frames = () =>
      ws.sent.map((s) => JSON.parse(s) as Record<string, unknown>)

    // 连接刚开、还没锚会话：必须发一帧空 viewing。它同时是「本页支持
    // viewing 协议」的声明——hub 据此把这页计入可裁剪的听众；不发只会
    // 让 hub 当成旧 FE，对该 host 全量放行（上行裁剪直接失效）。
    expect(frames().filter((f) => f.type === 'viewing')).toEqual([
      { v: 1, type: 'viewing', host: 'A', session: '' },
    ])

    t.reportViewingSession('s1')
    expect(frames()).toContainEqual({ v: 1, type: 'viewing', host: 'A', session: 's1' })

    // 重复上报同一会话是 no-op（store 的 sessionId 订阅会重复触发）。
    t.reportViewingSession('s1')
    expect(frames().filter((f) => f.type === 'viewing')).toHaveLength(2)

    // 切 host：同一帧里带新 host，旧会话名必须清掉（否则面板会把它
    // 显示成新 host 上的同名会话）。
    t.setHost('B')
    const afterSwitch = frames().filter((f) => f.type === 'viewing')
    expect(afterSwitch[afterSwitch.length - 1]).toEqual({
      v: 1,
      type: 'viewing',
      host: 'B',
      session: '',
    })

    // 丢会话（新建会话前 / 回到空状态）发空串，hub 据此清行。
    t.reportViewingSession(null)
    const cleared = frames().filter((f) => f.type === 'viewing')
    expect(cleared[cleared.length - 1]).toEqual({ v: 1, type: 'viewing', host: 'B', session: '' })

    // 重连（新 WS）后 hub 的行是新建的：onopen 必须把当前会话补报一次。
    t.reportViewingSession('s2')
    t.connect()
    await flush()
    const ws2 = instances[instances.length - 1]
    ws2.onopen?.()
    const reopened = ws2.sent.map((s) => JSON.parse(s) as Record<string, unknown>)
    expect(reopened).toContainEqual({ v: 1, type: 'viewing', host: 'B', session: 's2' })
  })

  it('访客身份不发 viewing 帧（会话随 subscribe 帧过白名单校验）', async () => {
    const tokens = new LocalTransport('', 'hub-secret')
    tokens.setConnectionMode('hub', 'https://hub.example')
    // 访客身份由 setGuestMode 建立；白名单只有 (h1, s1)。
    tokens.setGuestMode({
      role: 'guest',
      guest: { id: 'g_1', label: '小王', expiresAt: 0 },
      sessions: [{ hostId: 'h1', sessionId: 's1' }],
    })
    tokens.connect()
    await flush()
    const ws = instances[instances.length - 1]
    ws.onopen?.()
    tokens.reportViewingSession('s2')
    const sent = ws.sent.map((s) => JSON.parse(s) as Record<string, unknown>)
    expect(sent.filter((f) => f.type === 'viewing')).toEqual([])
  })
})
})

/** hub WS 重连等待：指数退避（上限 30s）+ ±20% 抖动。抖动只为把同时掉线
 * 的多个标签页/客户端摊开，不能让等待超出 base 的 ±20% 或跌破 0。 */
describe('reconnectDelayMs（指数退避 + 抖动）', () => {
  const base = (attempt: number) => Math.min(30_000, 1000 * 2 ** Math.min(attempt, 5))

  it('指数退避：base 为 1s 起、2 的 min(attempt,5) 次方、上限 30s', () => {
    expect(base(0)).toBe(1000)
    expect(base(3)).toBe(8000)
    expect(base(5)).toBe(30_000)
    expect(base(9)).toBe(30_000)
  })

  it('同一 attempt 多次调用结果不完全相同，且都落在 base 的 0.8~1.2 倍', () => {
    for (const attempt of [0, 1, 3, 5, 9]) {
      const lo = base(attempt) * 0.8
      const hi = base(attempt) * 1.2
      const samples = Array.from({ length: 40 }, () => reconnectDelayMs(attempt))
      for (const d of samples) {
        expect(Number.isInteger(d)).toBe(true)
        expect(d).toBeGreaterThanOrEqual(Math.round(lo))
        expect(d).toBeLessThanOrEqual(Math.round(hi))
      }
      // 40 次都落回同一个毫秒值意味着抖动没生效（随机源被固定/被删掉）。
      expect(new Set(samples).size).toBeGreaterThan(1)
    }
  })

  it('上限仍是 30s：抖动之后也不超过 36s', () => {
    const samples = Array.from({ length: 200 }, () => reconnectDelayMs(30))
    expect(Math.max(...samples)).toBeLessThanOrEqual(36_000)
  })
})

describe('写操作幂等头（Idempotency-Key）', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  function stubFetch() {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response('{}', { status: 200 }),
    )
    vi.stubGlobal('fetch', fetchMock)
    return fetchMock
  }

  it('opts.idempotencyKey → 请求头', async () => {
    const t = makeTransport()
    const fetchMock = stubFetch()

    await t.apiFetch('/api/prompt', { method: 'POST' }, { idempotencyKey: 'idem-1' })

    expect(
      new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get('Idempotency-Key'),
    ).toBe('idem-1')
  })

  it('调用方显式设置的 Idempotency-Key 不被覆盖', async () => {
    const t = makeTransport()
    const fetchMock = stubFetch()

    await t.apiFetch(
      '/api/prompt',
      { method: 'POST', headers: { 'Idempotency-Key': 'caller-key' } },
      { idempotencyKey: 'opts-key' },
    )

    expect(
      new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get('Idempotency-Key'),
    ).toBe('caller-key')
  })

  it('没有 idempotencyKey 时不发该头（只读请求零额外开销）', async () => {
    const t = makeTransport()
    const fetchMock = stubFetch()

    await t.apiFetch('/api/sessions', { method: 'POST' })

    expect(
      new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get('Idempotency-Key'),
    ).toBeNull()
  })
})

describe('discoverLocalHost 并发探测', () => {
  it('多个候选端口并发发起探测，任一失败进入冷却不影响已命中端口绑定', async () => {
    const t = makeTransport()
    t.setConnectionMode('hub', 'https://hub.example')
    const resolvers = new Map<string, (res: Response) => void>()
    const started: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn((url: string) => {
        started.push(url)
        return new Promise<Response>((resolve) => {
          resolvers.set(url, resolve)
        })
      }),
    )

    try {
      const done = t.discoverLocalHost([
        { hostId: 'h1', port: 18765, online: true },
        { hostId: 'h2', port: 18766, online: true },
      ])
      // 两个端口应在任一应答落地前同时发出请求。
      expect(started).toHaveLength(2)
      expect(started).toEqual(
        expect.arrayContaining([
          'http://127.0.0.1:18765/api/hosts',
          'http://127.0.0.1:18766/api/hosts',
        ]),
      )

      resolvers.get('http://127.0.0.1:18765/api/hosts')!(
        new Response(
          JSON.stringify({
            hosts: [{ hostId: 'h1', local: true }],
            authRequired: false,
          }),
          { status: 200 },
        ),
      )
      resolvers.get('http://127.0.0.1:18766/api/hosts')!(
        new Response('down', { status: 503 }),
      )

      const primary = await done
      expect(primary).toBe('h1')
      expect(t.getLocalRoute('h1')?.port).toBe(18765)
      expect(t.getLocalRoute('h2')).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })
})
