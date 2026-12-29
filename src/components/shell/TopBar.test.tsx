import { runtimeInfo } from '../../test/runtime'
import type { MagpieMode, MagpieSnapshot } from '../../api/types/session.magpie.generated'
import type { HostSession } from '../../api/types/sessions'
import { describe, expect, it, vi, beforeEach, beforeAll, afterAll } from 'vitest'
import { render, screen, fireEvent, within, act, waitFor } from '@testing-library/react'
import { TopBar } from './TopBar'
import { HostOverviewProvider } from './HostSessions'
import { useChatStore } from '../../store/chat'
import { useUiStore } from '../../store/ui'
import { usePromptQueue } from '../../store/promptQueue'
import { useThemeStore } from '../../store/theme'

/** GET /api/subscribers（订阅者详情面板）。 */
const { listSubscribers, magpieUsage, hostOverview } = vi.hoisted(() => ({
  hostOverview: vi.fn<(id: string, signal: AbortSignal) => Promise<HostSession[]>>(),
  listSubscribers: vi.fn(async () => [] as unknown[]),
  magpieUsage: vi.fn<(id: string, period: string, signal: AbortSignal, mode: MagpieMode) => Promise<MagpieSnapshot>>(),
}))

/** 已验证的本机近路候选（hostId → route），TopBar 用它逐行标「直连 / 中继」。 */
const localRoutes = new Map<
  string,
  { base: string; port: number; authRequired: boolean }
>()
/** 显式通路选择（hostId → 'auto' | 'relay'）。 */
const routeChoices = new Map<string, string>()
/** 门禁那把：默认空 = 未登录（退出入口整体不显示）。 */
let accessToken = ''

vi.mock('../../api/client', () => ({
  transport: {
    onEvent: () => () => {},
    listSessions: vi.fn(async () => ({ sessions: [] })),
    pairingCode: vi.fn(async () => ({ code: 'PAIR-CODE-123', ttl: 300 })),
    getHubUrl: vi.fn(() => ''),
    getLocalRoute: (hostId: string) => localRoutes.get(hostId) ?? null,
    // 通路三态：有候选 + 没显式选中继 = 直连；有候选但选了中继 / 无候选 = 中继
    // （钥匙链路的 pending 态由 localTransport 自己的用例覆盖）
    activeRouteFor: (hostId: string) =>
      localRoutes.has(hostId) && routeChoices.get(hostId) !== 'relay' ? 'direct' : 'relay',
    hasLocalCandidate: (hostId: string) => localRoutes.has(hostId),
    getRouteChoice: (hostId: string) => routeChoices.get(hostId) ?? 'auto',
    setRouteChoice: vi.fn(),
    getAccessToken: () => accessToken,
    searchNativeHistory: vi.fn(async () => ({ hits: [], bootstrapping: false })),
    hubStats: vi.fn(async () => ({})),
    hostOverview,
    magpieUsage,
    hostPerformance: vi.fn(async (id: string) => ({
      hostId: id, logicalCpus: 12, cpuPercent: 17.3, memoryUsed: 4 * 1024 ** 3, memoryTotal: 16 * 1024 ** 3,
      capri: { name: 'Capri Host', pid: 111, cpuPercent: 0, rss: 16 * 1024 ** 2 },
      agents: [{ name: id, pid: 1234, cpuPercent: 150, rss: null }],
    })),
    listSubscribers,
  },
}))

function resetChat(over: Record<string, unknown> = {}) {
  localRoutes.clear()
  routeChoices.clear()
  accessToken = ''
  useChatStore.setState({
    hostName: '',
    hostId: 'local',
    runtimeHost: 'local',
    sessionId: undefined,
    runtimes: undefined,
    workspace: undefined,
    hosts: [],
    feSubscribers: undefined,
    mode: 'local',
    selectedHostId: '',
    conn: 'connecting',
    layerErrors: {},
    gitInfo: undefined,
    cwd: '',
    homeDir: '/home/user',
    usage: undefined,
    goalState: undefined,
    todos: [],
    entries: [],
    topTasks: [],
    scheduledTasks: [],
    models: [],
    modelName: '',
    historyOpen: false,
    resetToEmpty: vi.fn(),
    switchHost: vi.fn(async () => undefined),
    ...over,
  })
  useUiStore.setState({
    overlay: null,
    tasksBarOpen: false,
    queuePanelOpen: false,
    sidebarCollapsed: false,
  })
  usePromptQueue.setState({ queue: [], sessionId: undefined })
}

describe('TopBar', () => {
  beforeAll(() => {
    // jsdom 尚未实现原生 dialog 的顶层显示。
    Object.assign(HTMLDialogElement.prototype, {
      showModal(this: HTMLDialogElement) { this.open = true },
      close(this: HTMLDialogElement) { this.open = false },
    })
  })
  afterAll(() => {
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal')
    Reflect.deleteProperty(HTMLDialogElement.prototype, 'close')
  })
  beforeEach(() => resetChat())

  it('用量先显示，自动补齐额度，刷新完成或关闭后停止读取', async () => {
    vi.useFakeTimers()
    magpieUsage.mockClear()
    const usage = { period: 'today' as const, calls: 4321, errors: 0, input: 0, output: 0, cache_read: 0, cache_write: 0, reasoning: 0, unpriced: 0 }
    const pending = { hostId: 'local', usage, quotas: [], refreshing: true }
    magpieUsage.mockResolvedValueOnce(pending)
      .mockResolvedValueOnce({ ...pending, quotas: [{ provider: 'example', balance: '¥12' }] })
      .mockResolvedValueOnce({ ...pending, refreshing: false, quotas: [{ provider: 'example', balance: '¥10' }, { provider: 'agy' }] })
      .mockResolvedValueOnce(pending)
    try {
      render(<TopBar />)
      await act(async () => { fireEvent.click(screen.getByTitle(/Magpie/)) })
      expect(screen.getByText('4,321')).toBeInTheDocument()
      expect(screen.queryByText(/暂无可查询/)).toBeNull()
      await act(() => vi.advanceTimersByTimeAsync(750))
      expect(screen.getByText(/¥12/)).toBeInTheDocument()
      await act(() => vi.advanceTimersByTimeAsync(30_000))
      expect(screen.getByText(/¥10/)).toBeInTheDocument()
      expect(screen.getByText('agy')).toBeInTheDocument()
      expect(magpieUsage.mock.calls.map(call => call[3])).toEqual(['open', 'read', 'read'])
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: '刷新' })) })
      fireEvent.keyDown(window, { key: 'Escape' })
      await act(() => vi.advanceTimersByTimeAsync(30_000))
      expect(magpieUsage.mock.calls.map(call => call[3])).toEqual(['open', 'read', 'read', 'refresh'])
    } finally {
      vi.useRealTimers()
      magpieUsage.mockClear()
    }
  })

  it('按选中设备加载额度，切换查询和关闭时丢弃未完成的结果', async () => {
    const pending: ((snapshot: MagpieSnapshot) => void)[] = []
    magpieUsage.mockImplementation(() => new Promise(resolve => pending.push(resolve)))
    resetChat({ mode: 'hub', selectedHostId: 'first', hostId: 'first', conn: 'ready' })
    render(<TopBar />)
    expect(magpieUsage).not.toHaveBeenCalled()
    fireEvent.click(screen.getByTitle(/Magpie/))
    expect(magpieUsage.mock.calls[0].slice(0, 2)).toEqual(['first', 'today'])
    fireEvent.click(screen.getByRole('button', { name: /7 天/ }))
    expect(magpieUsage.mock.calls[0][2].aborted).toBe(true)
    expect(magpieUsage.mock.calls[1].slice(0, 2)).toEqual(['first', '7d'])
    await act(async () => pending[1]({
      hostId: 'first', quotas: [{ provider: 'first-provider', windows: [{ name: 'weekly', remaining: 0 }] }], usageError: 'usage-timeout',
    }))
    expect(screen.getByText('first-provider')).toBeInTheDocument()
    expect(screen.getByText(/剩余 0%/)).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('usage-timeout')
    await act(async () => pending[0]({ hostId: 'first', quotas: [{ provider: 'outdated' }] }))
    expect(screen.queryByText('outdated')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '刷新' }))
    expect(magpieUsage.mock.calls[2][3]).toBe('refresh')
    const usage = { calls: 18, errors: 0, input: 2500, output: 320, cache_read: 0, cache_write: 0, reasoning: 0, unpriced: 0 }
    await act(async () => pending[2]({
      hostId: 'first', usage: { ...usage, period: '7d' }, quotas: [{ provider: 'first-provider', usage: { ...usage, input: 1357 } }],
    }))
    expect(screen.getByText(/1,357/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /30 天/ }))
    expect(magpieUsage.mock.calls[3][3]).toBe('read')
    expect(screen.queryByText(/1,357/)).toBeNull()
    expect(screen.getByText('first-provider')).toBeInTheDocument()
    act(() => useChatStore.setState({ selectedHostId: 'second' }))
    expect(magpieUsage.mock.calls[3][2].aborted).toBe(true)
    expect(magpieUsage.mock.calls[4].slice(0, 2)).toEqual(['second', 'today'])
    expect(screen.queryByText('first-provider')).toBeNull()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(magpieUsage.mock.calls[4][2].aborted).toBe(true)
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('本地模式：静态 Localhost 标签，无下拉', () => {
    render(<TopBar />)
    expect(screen.getByText('Localhost')).not.toBeNull()
    expect(screen.queryByTitle(/右键可管理/)).toBeNull()
  })

  it('非本地：host 切换器显示连接状态标签', () => {
    resetChat({
      mode: 'hub',
      hostName: 'MyHost',
      selectedHostId: 'h1',
      hosts: [{ hostId: 'h1', hostName: 'MyHost', online: true }],
      conn: 'ready',
    })
    render(<TopBar />)
    const trigger = screen.getByTitle(/右键可管理/)
    fireEvent.click(trigger)
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    // 切换 host（title 带通路提示）
    fireEvent.click(screen.getByTitle(/切换到 MyHost（.*右键可管理）/))
    expect(useChatStore.getState().switchHost).toHaveBeenCalledWith('h1')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
  })

  it('面板打开前同步会话，关着时持续更新，重复打开直接使用最新快照', async () => {
    vi.useFakeTimers()
    const host = { hostId: 'mac', hostName: 'Studio', online: true }
    const row: HostSession = {
      sessionId: 'first', runtimeId: 'pi', cwd: '/project', agent: 'Pi', title: '检查目录', state: 'running', at: 100,
    }
    const latest = { ...row, title: '更改完成', state: 'finished' as const, at: 200 }
    hostOverview.mockReset().mockResolvedValueOnce([row]).mockResolvedValueOnce([latest])
    resetChat({ mode: 'hub', conn: 'ready', selectedHostId: 'mac', hostName: 'Studio', hosts: [
      host, { ...host, hostId: 'offline', online: false }, { ...host, hostId: 'old', upgradeRequired: true },
    ] })
    try {
      render(<HostOverviewProvider><TopBar /></HostOverviewProvider>)
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(hostOverview).toHaveBeenCalledExactlyOnceWith('mac', expect.any(AbortSignal))
      const trigger = screen.getByTitle(/右键可管理 Host/)
      fireEvent.click(trigger)
      expect(screen.getByText(row.title)).toBeVisible()
      fireEvent.click(screen.getByRole('button', { name: '关闭' }))
      await act(() => vi.advanceTimersByTimeAsync(5000))
      fireEvent.click(trigger)
      fireEvent.click(screen.getByText(latest.title))
      expect(useChatStore.getState().switchHost).toHaveBeenCalledExactlyOnceWith('mac', latest)
      expect(hostOverview).toHaveBeenCalledTimes(2)
    } finally {
      vi.useRealTimers()
    }
  })

  it('Host 状态变化会立即重读，丢弃过时请求，失败时保留上一次结果', async () => {
    vi.useFakeTimers()
    const host = { hostId: 'mac', hostName: 'Studio', online: true }
    const row: HostSession = {
      sessionId: 'second', runtimeId: 'pi', cwd: '/project', agent: 'Pi', title: '待审批的命令', state: 'approval', at: 200,
    }
    let late!: (rows: HostSession[]) => void
    hostOverview.mockReset().mockImplementationOnce(() => new Promise(resolve => { late = resolve }))
      .mockResolvedValueOnce([row]).mockRejectedValueOnce(new Error('offline'))
    resetChat({ mode: 'hub', conn: 'ready', selectedHostId: 'mac', hostName: 'Studio', hosts: [host] })
    try {
      render(<HostOverviewProvider><TopBar /></HostOverviewProvider>)
      await act(() => vi.advanceTimersByTimeAsync(0))
      act(() => useChatStore.setState({ hosts: [{ ...host, pendingCount: 1 }] }))
      await act(() => vi.advanceTimersByTimeAsync(0))
      expect(hostOverview.mock.calls[0][1].aborted).toBe(true)
      await act(async () => late([]))
      await act(() => vi.advanceTimersByTimeAsync(5000))
      fireEvent.click(screen.getByTitle(/右键可管理 Host/))
      expect(screen.getByText(row.title)).toBeVisible()
      act(() => useChatStore.setState({ hosts: [{ ...host, online: false }] }))
      await act(() => vi.advanceTimersByTimeAsync(10000))
      expect(hostOverview).toHaveBeenCalledTimes(3)
      expect(screen.queryByText(row.title)).toBeNull()
    } finally {
      vi.useRealTimers()
    }
  })

  it('仅选中行能打开性能面板；切换后丢弃旧数据，离线时等恢复再读取', async () => {
    const alpha = { hostId: 'alpha', hostName: 'Studio', online: true }
    const beta = { hostId: 'beta', hostName: 'Server', online: false }
    resetChat({ mode: 'hub', hostName: 'Studio', selectedHostId: 'alpha', hosts: [alpha, beta], conn: 'ready' })
    render(<TopBar />)
    fireEvent.click(screen.getByTitle(/右键可管理/))
    fireEvent.click(screen.getByRole('button', { name: /性能面板/ }))
    expect(useChatStore.getState().switchHost).not.toHaveBeenCalled()
    const dialog = within(await screen.findByRole('dialog'))
    expect(await dialog.findByText('25.0%')).toBeInTheDocument()
    const agent = within(dialog.getByRole('row', { name: /1234/ }))
    expect(agent.getByText('alpha')).toBeInTheDocument()
    expect(agent.getByText('150.0%')).toBeInTheDocument()
    expect(agent.getByText('—')).toBeInTheDocument()
    act(() => useChatStore.setState({ selectedHostId: 'beta', hostName: 'Server' }))
    expect(screen.queryByRole('table')).toBeNull()
    act(() => useChatStore.setState({ hosts: [alpha, { ...beta, online: true }] }))
    const next = await screen.findByRole('row', { name: /1234/ })
    expect(within(next).getByText('beta')).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('hub 模式在 host 块右侧显示在线 FE 订阅数；本地模式与旧 hub 不显示', () => {
    resetChat({
      mode: 'hub',
      hostName: 'H1',
      selectedHostId: 'h1',
      hosts: [{ hostId: 'h1', hostName: 'H1', online: true }],
      conn: 'ready',
    })
    render(<TopBar />)
    // 旧 hub 不带这个字段：没有任何数字，不是 0。
    expect(screen.queryByTitle(/FE 在线订阅/)).toBeNull()

    act(() => {
      useChatStore.setState({ feSubscribers: 3 })
    })
    expect(
      screen.getByTitle('Hub 当前 3 个 FE 在线订阅（含本页）').textContent,
    ).toBe('3')

    // 本地模式没有 hub 订阅，即使 store 里残留旧值也不渲染。
    resetChat({ mode: 'local', feSubscribers: 3 })
    render(<TopBar />)
    expect(screen.queryByTitle(/FE 在线订阅/)).toBeNull()
  })

  it('点订阅数打开详情面板（逐行列出订阅者）', async () => {
    resetChat({
      mode: 'hub',
      hostName: 'H1',
      selectedHostId: 'h1',
      hosts: [{ hostId: 'h1', hostName: 'H1', online: true }],
      conn: 'ready',
      feSubscribers: 1,
    })
    listSubscribers.mockImplementationOnce(async () => [
      { id: 1, role: 'admin', connectedAt: Date.now() },
      { id: 2, role: 'user', userId: 'u1', userLabel: '阿本', connectedAt: Date.now() },
      { id: 3, role: 'guest', guestId: 'g1', guestLabel: '访客甲', connectedAt: Date.now() },
    ])
    const { container } = render(<TopBar />)
    fireEvent.click(screen.getByTitle(/FE 在线订阅/))
    expect(await screen.findByText('在线订阅者')).toBeTruthy()
    expect(listSubscribers).toHaveBeenCalled()
    await screen.findByText('阿本')
    const rowOf = (id: number) =>
      container.querySelector(`[data-subscriber-id="${id}"]`) as HTMLElement
    expect(within(rowOf(1)).getByText('管理员')).toBeTruthy()
    // 普通用户必须显示自己的用户名，且不能落进「管理员」分支
    expect(within(rowOf(2)).getByText('用户')).toBeTruthy()
    expect(within(rowOf(2)).getByText('阿本')).toBeTruthy()
    expect(within(rowOf(2)).queryByText('管理员')).toBeNull()
    expect(within(rowOf(3)).getByText('访客')).toBeTruthy()
    expect(within(rowOf(3)).getByText('访客甲')).toBeTruthy()
    fireEvent.keyDown(window, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByText('在线订阅者')).toBeNull())
  })

  it('host 列表行标记直连 / 中继通路；无近路候选的不显示通道', () => {
    resetChat({
      mode: 'hub',
      hostName: 'H1',
      selectedHostId: 'h1',
      hosts: [
        { hostId: 'h1', hostName: 'H1', online: true },
        { hostId: 'h2', hostName: 'H2', online: true },
        { hostId: 'h3', hostName: 'H3', online: true },
      ],
      conn: 'ready',
    })
    // resetChat 会清空近路表，测本机标记前再登记一次
    localRoutes.set('h1', {
      base: 'http://127.0.0.1:8765',
      port: 8765,
      authRequired: false,
    })
    // h3 有近路候选但显式选了中继——通道标记照常显示
    localRoutes.set('h3', {
      base: 'http://127.0.0.1:9000',
      port: 9000,
      authRequired: false,
    })
    routeChoices.set('h3', 'relay')
    render(<TopBar />)
    fireEvent.click(screen.getByTitle(/右键可管理/))
    // 有近路候选的行标通道：h1 直连、h3 中继
    expect(screen.getByText('直连')).not.toBeNull()
    expect(screen.getByText('中继')).not.toBeNull()
    expect(screen.getByTitle(/直连 http:\/\/127\.0\.0\.1:8765/)).not.toBeNull()
    expect(screen.getByTitle(/经 Hub 中继/)).not.toBeNull()
    // h2 无近路候选：行内不标通道，悬停提示也不带通路信息
    const h2 = screen.getByTitle(/切换到 H2/)
    expect(h2.getAttribute('title')).not.toContain('中继')
    expect(h2.closest('div')?.textContent).not.toMatch(/直连|待验证|中继/)
    expect(screen.getAllByText(/直连|待验证|中继/)).toHaveLength(2)
  })

  it('host 列表行显示实时状态（思考中/待处理/启动中/空闲）', () => {
    resetChat({
      mode: 'hub',
      hostName: 'H1',
      selectedHostId: 'h1',
      hosts: [
        { hostId: 'h1', hostName: 'H1', online: true, busy: true },
        { hostId: 'h2', hostName: 'H2', online: true, busy: false, pendingCount: 2 },
        { hostId: 'h3', hostName: 'H3', online: true, booting: true },
        { hostId: 'h4', hostName: 'H4', online: true, busy: false, pendingCount: 0 },
        { hostId: 'h5', hostName: 'H5', online: false, busy: true },
      ],
      conn: 'ready',
    })
    const { container } = render(<TopBar />)
    fireEvent.click(screen.getByTitle(/右键可管理/))
    expect(screen.getByText('思考中')).not.toBeNull()
    expect(screen.getByText('待处理')).not.toBeNull()
    expect(screen.getByText('启动中')).not.toBeNull()
    expect(screen.getByText('空闲')).not.toBeNull()
    // 离线 host 不显示状态文字（also title 不带状态）
    expect(container.textContent).not.toContain('h5 · 思考中')
    // 思考中行：蓝色呼吸点（只看下拉行，顶栏名称前同样有两颗点）
    const dots = screen.getByTitle(/切换到 H1/).querySelectorAll('span.h-1\\.5')
    expect(dots[0]?.className).toContain('bg-gn-blue')
    expect(dots[0]?.className).toContain('animate-pulse')
  })

  it('host 名称前两颗点：左点汇总其他 Host，右点反映当前 Host', () => {
    resetChat({
      mode: 'hub',
      hostName: 'H1',
      selectedHostId: 'h1',
      hosts: [
        { hostId: 'h1', hostName: 'H1', online: true, busy: true },
        { hostId: 'h2', hostName: 'H2', online: true },
        { hostId: 'h3', hostName: 'H3', online: false },
      ],
      conn: 'busy',
    })
    const { container } = render(<TopBar />)
    const others = container.querySelector('[data-host-dot="others"]')
    const current = container.querySelector('[data-host-dot="current"]')
    expect(others?.className).toContain('bg-gn-green')
    expect(current?.className).toContain('bg-gn-blue')
    expect(current?.className).toContain('animate-pulse')
    expect(screen.getByTitle(/其他 Host：空闲 · 当前 Host：正忙/)).not.toBeNull()
  })

  it('只有一台 Host 时只画当前 Host 一个点', () => {
    resetChat({
      mode: 'hub',
      hostName: 'H1',
      selectedHostId: 'h1',
      hosts: [{ hostId: 'h1', hostName: 'H1', online: true }],
      conn: 'ready',
    })
    const { container } = render(<TopBar />)
    expect(container.querySelector('[data-host-dot="current"]')).not.toBeNull()
    expect(container.querySelector('[data-host-dot="others"]')).toBeNull()
    const btn = screen.getByTitle(/右键可管理/)
    expect(btn.getAttribute('title')).not.toContain('其他 Host')
    expect(btn.getAttribute('title')).toContain('当前 Host：空闲')
  })

  it('hosts 为空时的合成兜底行不标实时状态（没有数据，别假装「空闲」）', () => {
    resetChat({ mode: 'hub', conn: 'ready', hosts: [], hostId: 'local', hostName: 'Local Host' })
    render(<TopBar />)
    fireEvent.click(screen.getByTitle(/右键可管理/))
    expect(screen.queryByText('空闲')).toBeNull()
  })

  it('conn error / 分层错误改用状态点指示：红错误、黄警告，且压过正忙', () => {
    const { rerender, container } = render(<TopBar />)
    expect(screen.getByText('Localhost')).not.toBeNull()
    resetChat({
      mode: 'hub',
      conn: 'connecting',
      hostName: 'H',
      hosts: [{ hostId: 'h1', hostName: 'H', online: true }],
    })
    rerender(<TopBar />)
    expect(screen.getByText('connecting')).not.toBeNull()
    resetChat({
      mode: 'hub',
      conn: 'error',
      hostName: 'H',
      hosts: [{ hostId: 'h1', hostName: 'H', online: true }],
    })
    rerender(<TopBar />)
    expect(screen.getByText('error')).not.toBeNull()
    // conn error 同样由当前 Host 的红点指示
    expect(container.querySelector('[data-host-dot="current"]')?.className).toContain('bg-gn-red')
    // error 级：host 名照常显示，红点指示错误；提示在 header 内，
    // 窄屏独占一行，桌面回到行内。
    resetChat({
      mode: 'hub',
      conn: 'ready',
      hostName: 'H',
      hosts: [{ hostId: 'h1', hostName: 'H', online: true }],
      layerErrors: { host: { level: 'error', message: 'host down', at: 1 } },
    })
    rerender(<TopBar />)
    const errRow = screen.getByText('host down').closest('[role=alert]')
    expect(errRow?.className).toContain('text-gn-red')
    expect(errRow?.textContent).toContain('host')
    expect(errRow?.closest('header')).not.toBeNull()
    expect(screen.getByText('H')).not.toBeNull()
    expect(container.querySelector('[data-host-dot="current"]')?.className).toContain('bg-gn-red')
    expect(screen.getByTitle(/当前 Host：错误/)).not.toBeNull()
    expect(container.querySelector('svg.lucide-triangle-alert')).toBeNull()
    // warning 级：黄点，且优先级高于正忙（host 仍 busy）
    resetChat({
      mode: 'hub',
      conn: 'ready',
      hostName: 'H',
      hosts: [{ hostId: 'h1', hostName: 'H', online: true, busy: true }],
      layerErrors: { host: { level: 'warning', message: 'host slow', at: 2 } },
    })
    rerender(<TopBar />)
    const warnRow = screen.getByText('host slow').closest('[role=alert]')
    expect(warnRow?.className).toContain('text-gn-warning')
    const current = container.querySelector('[data-host-dot="current"]')
    expect(current?.className).toContain('bg-gn-warning')
    expect(current?.className).not.toContain('bg-gn-blue')
    expect(screen.getByTitle(/当前 Host：警告/)).not.toBeNull()
    expect(container.querySelectorAll('svg.lucide-triangle-alert')).toHaveLength(0)
    expect(screen.getByText('H')).not.toBeNull()
  })

  it('local 模式保留内联提示（没有状态点，也不再画单独告警图标）', () => {
    resetChat({
      mode: 'local',
      conn: 'ready',
      hostName: 'H',
      layerErrors: { hub: { level: 'error', message: '与 hub 的连接已断开', at: 3 } },
    })
    const { container } = render(<TopBar />)
    expect(screen.getByText('Localhost')).not.toBeNull()
    const row = screen.getByText('与 hub 的连接已断开').closest('[role=alert]')
    expect(row?.closest('header')).not.toBeNull()
    expect(row?.textContent).toContain('hub')
    expect(container.querySelector('[data-host-dot]')).toBeNull()
    expect(container.querySelector('svg.lucide-triangle-alert')).toBeNull()
  })

  it('host 下拉：右键当前 host 弹出操作菜单 → 打开修改名称弹窗', () => {
    resetChat({
      mode: 'hub',
      conn: 'ready',
      hostName: 'H',
      selectedHostId: 'h1',
      hosts: [{ hostId: 'h1', hostName: 'H', online: true }],
    })
    render(<TopBar />)
    fireEvent.contextMenu(screen.getByTitle(/右键可管理/))
    fireEvent.click(screen.getByText('修改名称'))
    expect(screen.getByText('修改 Host 名称')).toBeInTheDocument()
  })

  it('host 下拉：添加 Host 打开配对码弹窗', async () => {
    resetChat({
      mode: 'hub',
      conn: 'ready',
      hosts: [],
      hostId: 'local',
      hostName: 'Local Host',
    })
    render(<TopBar />)
    fireEvent.click(screen.getByTitle(/右键可管理/))
    fireEvent.click(screen.getByTitle(/获取新配对码/))
    await vi.waitFor(() => {
      expect(screen.getByText('PAIR-CODE-123')).not.toBeNull()
    })
  })

  it('host 下拉：已登录时提供「切换到访客模式」，点击交给上层', () => {
    const onEnterGuest = vi.fn()
    resetChat({
      mode: 'hub',
      conn: 'ready',
      hostName: 'H',
      selectedHostId: 'h1',
      hosts: [{ hostId: 'h1', hostName: 'H', online: true }],
    })
    accessToken = 'hub-key'
    render(<TopBar onEnterGuest={onEnterGuest} />)
    fireEvent.click(screen.getByTitle(/右键可管理/))
    fireEvent.click(screen.getByTitle(/切换到访客模式/))
    expect(onEnterGuest).toHaveBeenCalledTimes(1)
    // 点完下拉收起
    expect(screen.queryByTitle(/切换到访客模式/)).toBeNull()
  })

  it('未登录 / 没传 onEnterGuest 时不提供切访客入口', () => {
    resetChat({
      mode: 'hub',
      conn: 'ready',
      hostName: 'H',
      selectedHostId: 'h1',
      hosts: [{ hostId: 'h1', hostName: 'H', online: true }],
    })
    // 有回调但没登录：没有可用的身份可切
    const { unmount } = render(<TopBar onEnterGuest={vi.fn()} />)
    fireEvent.click(screen.getByTitle(/右键可管理/))
    expect(screen.queryByTitle(/切换到访客模式/)).toBeNull()
    unmount()

    // 已登录但上层没给回调：纯 local 等场景
    accessToken = 'hub-key'
    render(<TopBar />)
    fireEvent.click(screen.getByTitle(/右键可管理/))
    expect(screen.queryByTitle(/切换到访客模式/)).toBeNull()
  })

  it('退出登录在 host 下拉里（「添加 Host」下面），右上角不再有', () => {
    const onLogout = vi.fn()
    resetChat({
      mode: 'hub',
      conn: 'ready',
      hostName: 'H',
      selectedHostId: 'h1',
      hosts: [{ hostId: 'h1', hostName: 'H', online: true }],
    })
    accessToken = 'hub-key'
    const { container } = render(<TopBar onLogout={onLogout} />)
    // 收起时整个 header 里不该有退出入口。
    expect(container.querySelector('header')?.textContent).not.toContain('退出')
    fireEvent.click(screen.getByTitle(/右键可管理/))
    const add = screen.getByTitle('获取新配对码，在另一台机器上接入 hub')
    const out = screen.getByTitle('退出登录（清掉本机保存的 Hub 密钥；各台 Host 的近路钥匙保留）')
    // 顺序：退出登录紧跟在添加 Host 之后。
    expect(out.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()
    fireEvent.click(out)
    expect(onLogout).toHaveBeenCalled()
  })

  it('纯 local 模式没有 host 下拉，退出仍留在右上角', () => {
    const onLogout = vi.fn()
    resetChat({ mode: 'local', conn: 'ready', hostName: 'H' })
    accessToken = 'host-key'
    render(<TopBar onLogout={onLogout} />)
    expect(screen.queryByTitle(/右键可管理/)).toBeNull()
    fireEvent.click(screen.getByTitle('退出登录（清掉本机保存的 Hub 密钥；各台 Host 的近路钥匙保留）'))
    expect(onLogout).toHaveBeenCalled()
  })

  it('未登录（无门禁密钥）时不显示退出入口', () => {
    resetChat({
      mode: 'hub',
      conn: 'ready',
      hostName: 'H',
      hosts: [{ hostId: 'h1', hostName: 'H', online: true }],
    })
    const onLogout = vi.fn()
    const { container } = render(<TopBar onLogout={onLogout} />)
    fireEvent.click(screen.getByTitle(/右键可管理/))
    expect(container.textContent).not.toContain('退出')
    expect(onLogout).not.toHaveBeenCalled()
  })

  it('Git 入口由设备能力控制，运行时无法单独授权', () => {
    const pi = runtimeInfo('pi')
    resetChat({ conn: 'ready', sessionId: 'pi_' + 'a'.repeat(32), runtimes: [pi] })
    const onOpenGit = vi.fn()
    render(<TopBar onOpenGit={onOpenGit} />)
    fireEvent.click(screen.getByRole('button', { name: '更多操作' }))
    expect(screen.queryAllByRole('button', { name: 'Git' })).toHaveLength(0)
    act(() => useChatStore.setState({ runtimes: [{ ...pi, capabilities: { gitDiff: true } }] }))
    expect(screen.queryAllByRole('button', { name: 'Git' })).toHaveLength(0)
    act(() => useChatStore.setState({ workspace: { version: 1, gitRead: false } }))
    expect(screen.queryAllByRole('button', { name: 'Git' })).toHaveLength(0)
    act(() => useChatStore.setState({ workspace: { version: 1, gitRead: true }, runtimes: [pi] }))
    const buttons = screen.getAllByRole('button', { name: 'Git' })
    expect(buttons).toHaveLength(2)
    act(() => useChatStore.setState({ runtimeHost: undefined, workspace: undefined }))
    for (const button of buttons) {
      expect(button).toBeVisible()
      expect(button).toBeDisabled()
    }
    fireEvent.click(buttons[1])
    expect(onOpenGit).not.toHaveBeenCalled()
    act(() => useChatStore.setState({ runtimeHost: 'local', workspace: { version: 1, gitRead: true } }))
    fireEvent.click(buttons[1])
    expect(onOpenGit).toHaveBeenCalledOnce()
    expect(screen.getAllByRole('button', { name: 'Git' })).toHaveLength(1)
    act(() => useChatStore.setState({ sessionId: undefined, runtimes: undefined }))
  })

  it('桌面操作按钮：mcp / git / ext / settings', () => {
    resetChat({ conn: 'ready', sessionId: 's1', workspace: { version: 1, gitRead: true, gitWrite: true },
      runtimes: [runtimeInfo('grok', { catalogRuntimeScoped: true, 'catalog.mcp': true, 'catalog.hooks': true, 'catalog.hooks.manage': true })] })
    const onOpenMcp = vi.fn()
    const onOpenGit = vi.fn()
    render(<TopBar onOpenMcp={onOpenMcp} onOpenGit={onOpenGit} />)
    fireEvent.click(screen.getByTitle('MCP 服务器状态'))
    expect(onOpenMcp).toHaveBeenCalled()
    fireEvent.click(screen.getByTitle('Git 面板 — 工作区状态 / diff / 提交'))
    expect(onOpenGit).toHaveBeenCalled()
    fireEvent.click(screen.getByTitle('扩展（/hooks /plugins /skills /workflows）'))
    expect(useUiStore.getState().overlay).toEqual({ kind: 'extensions', tab: 'hooks' })
    fireEvent.click(screen.getByTitle('设置（F2）'))
    expect(useUiStore.getState().overlay).toEqual({ kind: 'settings' })
  })

  it('桌面操作按钮：对应面板打开时共用选中高亮；再点关闭', () => {
    resetChat({ conn: 'ready', sessionId: 's1', workspace: { version: 1, gitRead: true, gitWrite: true },
      runtimes: [runtimeInfo('grok', { catalogRuntimeScoped: true, 'catalog.mcp': true, 'catalog.hooks': true, 'catalog.hooks.manage': true })] })
    render(<TopBar onOpenMcp={() => {}} onOpenGit={() => {}} mcpOpen gitOpen />)
    for (const title of [
      'MCP 服务器状态',
      'Git 面板 — 工作区状态 / diff / 提交',
    ]) {
      expect(screen.getByTitle(title)).toHaveClass('bg-gn-bg-highlight')
    }
    for (const [title, overlay] of [
      [
        '扩展（/hooks /plugins /skills /workflows）',
        { kind: 'extensions', tab: 'hooks' },
      ],
      ['设置（F2）', { kind: 'settings' }],
    ] as const) {
      act(() => {
        useUiStore.setState({ overlay })
      })
      expect(screen.getByTitle(title)).toHaveClass('bg-gn-bg-highlight')
      fireEvent.click(screen.getByTitle(title))
      expect(useUiStore.getState().overlay).toBeNull()
    }
  })

  it('侧边栏折叠按钮切换', () => {
    render(<TopBar />)
    fireEvent.click(screen.getByTitle('折叠会话侧边栏'))
    expect(useUiStore.getState().sidebarCollapsed).toBe(true)
    fireEvent.click(screen.getByTitle('展开会话侧边栏'))
    expect(useUiStore.getState().sidebarCollapsed).toBe(false)
  })

  it('移动端 new 按钮 → resetToEmpty', () => {
    render(<TopBar />)
    fireEvent.click(screen.getByTitle(/新建会话/))
    expect(useChatStore.getState().resetToEmpty).toHaveBeenCalled()
  })

  it('移动端历史按钮 → openHistory；面板出现会话列表', async () => {
    render(<TopBar />)
    fireEvent.click(screen.getByTitle('加载历史会话'))
    await vi.waitFor(() => {
      expect(useChatStore.getState().historyOpen).toBe(true)
      expect(screen.getByText('没有历史会话')).not.toBeNull()
    })
  })

  it('移动端历史下拉：搜索按钮展开搜索框，命中接管列表，收起后归位', async () => {
    render(<TopBar />)
    fireEvent.click(screen.getByTitle('加载历史会话'))
    await vi.waitFor(
      () => {
        expect(screen.getByText('没有历史会话')).not.toBeNull()
      },
      { interval: 5 },
    )
    // 下拉头部有搜索按钮（与桌面侧边栏同款，移动端带文字大热区）。
    const searchBtn = screen.getByRole('button', { name: '搜索历史会话' })
    expect(searchBtn.textContent).toContain('搜索')
    expect(screen.getByTitle('刷新会话列表').textContent).toContain('刷新')
    fireEvent.click(searchBtn)
    const input = screen.getByPlaceholderText(/标题.*目录/)
    // 查询生效 → 分组列表让位给命中列表（空结果文案来自搜索框）。
    fireEvent.change(input, { target: { value: 'foo' } })
    await vi.waitFor(
      () => {
        expect(screen.queryByText('没有历史会话')).toBeNull()
        expect(screen.getByText('没有匹配的会话')).not.toBeNull()
      },
      { interval: 5 },
    )
    // 收起下拉后重新打开：搜索归位为收起态（无输入框）。
    fireEvent.click(screen.getByRole('button', { name: 'close' }))
    fireEvent.click(screen.getByTitle('加载历史会话'))
    expect(screen.queryByPlaceholderText(/标题.*目录/)).toBeNull()
    await vi.waitFor(
      () => {
        expect(screen.getByText('没有历史会话')).not.toBeNull()
      },
      { interval: 5 },
    )
  })

  it('窄屏 ⋮ 菜单按视口夹取，不跑到屏幕左侧外', async () => {
    const original = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 320 })
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this.querySelector?.('button[aria-label="更多操作"]')) {
          return {
            x: 12, y: 46, left: 12, right: 41, top: 46, bottom: 78,
            width: 29, height: 32, toJSON: () => ({}),
          } as DOMRect
        }
        return {
          x: 0, y: 0, left: 0, right: 0, top: 0, bottom: 0,
          width: 0, height: 0, toJSON: () => ({}),
        } as DOMRect
      })
    try {
      render(<TopBar />)
      fireEvent.click(screen.getByRole('button', { name: '更多操作' }))
      await waitFor(() => {
        const menu = screen.getByRole('group', { name: '更多操作' })
        expect(menu).not.toBeNull()
        expect(menu.style.left).toBe('8px')
        expect(menu.style.top).toBe('82px')
        expect(menu.style.width).toBe('256px')
      })
    } finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: original })
    }
  })

  it('窄屏历史下拉按视口夹取，不跑到屏幕左侧外', async () => {
    const original = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 320 })
    const rectSpy = vi
      .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
      .mockImplementation(function (this: HTMLElement) {
        if (this.querySelector?.('button[title="加载历史会话"]')) {
          return {
            x: 12, y: 46, left: 12, right: 85, top: 46, bottom: 78,
            width: 73, height: 32, toJSON: () => ({}),
          } as DOMRect
        }
        return {
          x: 0, y: 0, left: 0, right: 0, top: 0, bottom: 0,
          width: 0, height: 0, toJSON: () => ({}),
        } as DOMRect
      })
    try {
      render(<TopBar />)
      fireEvent.click(screen.getByTitle('加载历史会话'))
      await waitFor(() => {
        const menu = screen.getByText('没有历史会话').closest('.gn-menu') as HTMLElement
        expect(menu).not.toBeNull()
        expect(menu.style.left).toBe('8px')
        expect(menu.style.top).toBe('82px')
        expect(menu.style.width).toBe('269px')
      })
    } finally {
      rectSpy.mockRestore()
      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: original })
    }
  })

  it('移动端历史下拉：点外部遮罩、点关闭按钮、按 Esc 均可收起，且搜索框按 Esc 只清空搜索', async () => {
    const { container } = render(<TopBar />)
    const open = () => fireEvent.click(screen.getByTitle('加载历史会话'))

    // 1. 点击外部全屏遮罩关闭
    open()
    await waitFor(() => expect(useChatStore.getState().historyOpen).toBe(true))
    const backdrop = container.querySelector<HTMLElement>('[data-history-backdrop]')
    expect(backdrop).not.toBeNull()
    fireEvent.click(backdrop!)
    expect(useChatStore.getState().historyOpen).toBe(false)

    // 2. 点击下拉标题栏内不被遮挡的关闭按钮收起
    open()
    await waitFor(() => expect(screen.getByRole('button', { name: 'close' })).toBeInTheDocument())
    const closeBtn = screen.getByRole('button', { name: 'close' })
    expect(closeBtn.closest('.gn-history-toolbar')).not.toBeNull()
    fireEvent.click(closeBtn)
    expect(useChatStore.getState().historyOpen).toBe(false)

    // 3. 按 Esc 收起；但在搜索输入框里按 Esc 先清空查询，不直接关整个下拉
    open()
    await waitFor(() => expect(useChatStore.getState().historyOpen).toBe(true))
    fireEvent.click(screen.getByRole('button', { name: '搜索历史会话' }))
    const input = screen.getByPlaceholderText(/标题.*目录/)
    fireEvent.change(input, { target: { value: 'abc' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(useChatStore.getState().historyOpen).toBe(true)
    expect(input).toHaveValue('')

    fireEvent.keyDown(window, { key: 'Escape' })
    expect(useChatStore.getState().historyOpen).toBe(false)
  })

  it('移动端 ⋮ 菜单：主题手风琴 + 操作项', async () => {
    resetChat({ conn: 'ready' })
    render(<TopBar />)
    const more = screen.getByRole('button', { name: '更多操作' })
    fireEvent.click(more)
    const menu = within(screen.getByRole('group', { name: '更多操作' }))
    fireEvent.click(menu.getByRole('button', { name: '主题' }))
    fireEvent.click(menu.getByRole('switch'))
    expect(useThemeStore.getState().preference).toBe('grokday')
    fireEvent.click(menu.getByRole('button', { name: 'Codex' }))
    expect(useThemeStore.getState().preference).toBe('codex')
    expect(more).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(more)
    const reopened = within(screen.getByRole('group', { name: '更多操作' }))
    fireEvent.click(reopened.getByRole('button', { name: '设置' }))
    expect(useUiStore.getState().overlay).toEqual({ kind: 'settings' })
    expect(more).toHaveAttribute('aria-expanded', 'false')
  })
})
