import { describe, expect, it, vi, beforeEach } from 'vitest'
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import type { McpListServer, McpToolInfo } from '../../../api/transport'
import { connectedRuntime } from '../../../test/runtime'

// ── store / api client mock ──
const h = vi.hoisted(() => {
  const chatState: Record<string, unknown> = {}
  /**
   * 订阅者集合：让 setStore 能推动已挂载的面板重渲染（mcpVersion 自增
   * → 重取列表这类"活 store"行为必须可测）。
   */
  const listeners = new Set<() => void>()
  return {
    chatState,
    listeners,
  }
})

vi.mock('../../../store/chat/store', async () => {
  const { useSyncExternalStore } = await vi.importActual<typeof import('react')>('react')
  const subscribe = (fn: () => void) => {
    h.listeners.add(fn)
    return () => {
      h.listeners.delete(fn)
    }
  }
  const useChatStore = Object.assign(
    (sel: (s: Record<string, unknown>) => unknown) =>
      // Selectors return store fields (stable refs), so the raw field is a
      // valid getSnapshot value.
      useSyncExternalStore(subscribe, () => sel(h.chatState)),
    { getState: () => h.chatState },
  )
  const service = { useChatStore }
  return { ...service, chatFor: () => service }
})

vi.mock('../../../api/client', () => ({
  transport: { onEvent: () => () => {} },
}))

import { McpPanel } from './McpPanel'

const mcpList = vi.fn()

function setStore(patch: Record<string, unknown>) {
  act(() => {
    Object.assign(h.chatState, patch)
    for (const l of [...h.listeners]) l()
  })
}

const tools: McpToolInfo[] = [
  { name: 'read', displayName: '读取', description: '读文件', enabled: true },
  { name: 'write', enabled: false },
]

beforeEach(() => {
  for (const k of Object.keys(h.chatState)) delete h.chatState[k]
  setStore({
    ...connectedRuntime('grok', {
      catalogRuntimeScoped: true, 'catalog.mcp': true, 'catalog.mcp.manage': true, 'catalog.mcp.toggleTool': true,
    }),
    sessionId: 'target', conn: 'ready',
    mcpServers: [],
    mcpInit: undefined,
    mcpVersion: 0,
    mcpList,
    syncMcpServers: vi.fn(),
  })
  mcpList.mockReset().mockResolvedValue([])
})

function renderPanel() {
  return render(<McpPanel open onClose={() => {}} />)
}

describe('McpPanel — 打开/关闭与状态区', () => {
  it('open=false → null', () => {
    const { container } = render(<McpPanel open={false} onClose={() => {}} />)
    expect(container.firstChild).toBeNull()
  })

  it('打开时拉取列表；事件流服务器行渲染', async () => {
    setStore({
      mcpServers: [
        { name: 'fs', status: 'ready' },
        { name: 'db', status: 'needs_auth', reason: 'oauth' },
      ],
    })
    renderPanel()
    await screen.findByText('fs')
    expect(screen.getByRole('status')).toHaveTextContent('oauth')
    expect(screen.getAllByRole('region')).toHaveLength(2)
  })

  it('没有任何服务器 → 只留一处准确空态（不再甩锅状态推送）', async () => {
    renderPanel()
    expect(await screen.findByText('没有已配置的服务器')).not.toBeNull()
    expect(screen.queryByText(/尚未收到服务器状态通知/)).toBeNull()
    // 上半区无内容时整块（含标题）不渲染，不与下半区重复空态
    expect(screen.queryByText('服务器状态')).toBeNull()
  })

  it('仅 list 有数据（事件流没推过状态）→ 计数与状态区都有内容', async () => {
    mcpList.mockResolvedValue([
      { name: 'fs', source: 'local', status: 'ready', tools: [] },
      { name: 'gh', source: 'managed', authRequired: true },
    ] as McpListServer[])
    renderPanel()
    const filter = await screen.findByRole('combobox', { name: '服务器状态' })
    fireEvent.change(filter, { target: { value: 'attention' } })
    expect(screen.queryByText('fs')).toBeNull()
    expect(screen.getByText('managed')).toBeVisible()
    fireEvent.change(filter, { target: { value: 'ready' } })
    expect(screen.queryByText('gh')).toBeNull()
    expect(screen.getByText('local')).toBeVisible()
  })

  it('待处理筛选覆盖配置、认证与部分目录失败，禁用优先于旧连接状态', async () => {
    mcpList.mockResolvedValue([
      { name: 'gh', authRequired: true },
      { name: 'linear', setupRequired: true },
      { name: 'fs', status: 'ready', resourceError: 'failed' },
      { name: 'off', enabled: false, status: 'ready' },
    ])
    renderPanel()
    const filter = await screen.findByRole('combobox', { name: '服务器状态' })
    fireEvent.change(filter, { target: { value: 'attention' } })
    expect(screen.getAllByRole('region').map(region => region.getAttribute('aria-label'))).toEqual(['gh', 'linear', 'fs'])
    fireEvent.change(filter, { target: { value: 'disabled' } })
    expect(screen.getByRole('region')).toHaveAccessibleName('off')
  })

  it('初始化进度随事件更新，完成后隐藏', async () => {
    setStore({ mcpInit: { total: 2, connected: 1, startedAt: 0 } })
    renderPanel()
    const progress = await screen.findByRole('progressbar')
    expect(progress).toHaveAttribute('value', '1')
    expect(progress).toHaveAttribute('max', '2')
    setStore({ mcpInit: { total: 2, connected: 2, startedAt: 0 } })
    expect(screen.queryByRole('progressbar')).toBeNull()
  })

  it('列表拉取失败 → 错误行；失败后重试成功恢复', async () => {
    mcpList.mockRejectedValueOnce(new Error('host dead'))
    renderPanel()
    expect(await screen.findByText('host dead')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '刷新列表' }))
    expect(await screen.findByText('没有已配置的服务器')).not.toBeNull()
  })

  it('Esc 关闭', async () => {
    const onClose = vi.fn()
    render(<McpPanel open onClose={onClose} />)
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalled()
  })
})

describe('McpPanel — mcpVersion 重取列表', () => {
  it('mcpVersion 自增（tools_changed / servers_updated）→ 重取', async () => {
    renderPanel()
    await waitFor(() => expect(mcpList).toHaveBeenCalledTimes(1))
    setStore({ mcpVersion: 1 })
    await waitFor(() => expect(mcpList).toHaveBeenCalledTimes(2))
  })

  it('重取后列表内容真的更新', async () => {
    mcpList.mockResolvedValueOnce([{ name: 'one' }] as McpListServer[])
    renderPanel()
    expect((await screen.findAllByText('one')).length).toBeGreaterThan(0)
    mcpList.mockResolvedValueOnce([{ name: 'two', status: 'ready' }] as McpListServer[])
    setStore({ mcpVersion: 2 })
    expect((await screen.findAllByText('two')).length).toBeGreaterThan(0)
    expect(screen.queryByText('one')).toBeNull()
  })

  it('mcpVersion 不变 → 其它 store 更新不会触发多余请求', async () => {
    renderPanel()
    await waitFor(() => expect(mcpList).toHaveBeenCalledTimes(1))
    setStore({ mcpServers: [{ name: 'fs', status: 'ready' }] })
    await new Promise((r) => setTimeout(r, 20))
    expect(mcpList).toHaveBeenCalledTimes(1)
  })

  it('迟到的旧响应不覆盖新结果（reqSeq 守卫）', async () => {
    setStore({ mcpVersion: 0 })
    let releaseFirst: (v: McpListServer[]) => void = () => {}
    mcpList
      .mockImplementationOnce(
        () =>
          new Promise<McpListServer[]>((res) => {
            releaseFirst = res
          }),
      )
      .mockResolvedValueOnce([{ name: 'fresh', status: 'ready' }] as McpListServer[])
    const { container } = renderPanel()
    await waitFor(() => expect(mcpList).toHaveBeenCalledTimes(1))
    setStore({ mcpVersion: 1 })
    expect((await screen.findAllByText('fresh')).length).toBeGreaterThan(0)
    releaseFirst([{ name: 'stale', status: 'error' }] as McpListServer[])
    await waitFor(() => expect(mcpList).toHaveBeenCalledTimes(2))
    expect(container.textContent).not.toContain('stale')
  })
})

describe('McpPanel — 工具目录', () => {
  it('切换期间锁定其他开关，失败后恢复实际状态', async () => {
    let fail!: (reason: Error) => void
    const mcpToggleTool = vi.fn(() => new Promise<void>((_, reject) => { fail = reject }))
    setStore({ mcpToggleTool })
    mcpList.mockResolvedValue([{ name: 'fs', tools }])
    renderPanel()
    fireEvent.click(await screen.findByRole('button', { name: /write/ }))
    const tool = screen.getByRole('switch', { name: '工具 write' })
    const service = screen.getByRole('switch', { name: '服务器 fs' })
    fireEvent.click(tool)
    expect(service).toBeDisabled()
    expect(tool).toBeDisabled()
    expect(mcpToggleTool).toHaveBeenCalledWith('fs', 'write', true)
    await act(async () => fail(new Error('denied')))
    expect(screen.getByRole('alert')).toHaveTextContent('denied')
    expect(tool).toHaveAttribute('aria-checked', 'false')
    expect(service).toBeEnabled()
  })

  it('合并事件和列表，仅在异常时展示诊断，恢复后保留工具详情', async () => {
    setStore({ mcpServers: [{ name: 'fs', status: 'unavailable', reason: 'handshake_failed', detail: '502' }] })
    mcpList.mockResolvedValue([{ name: 'fs', status: 'ready', source: 'local', tools }])
    renderPanel()
    const server = within(await screen.findByRole('region', { name: 'fs' }))
    fireEvent.click(await server.findByRole('button', { name: 'read' }))
    expect(server.getByText('读文件')).toBeVisible()
    expect(server.getByRole('status')).toHaveTextContent('handshake_failed · 502')
    expect(screen.getAllByRole('region')).toHaveLength(1)
    setStore({ mcpServers: [{ name: 'fs', status: 'ready', reason: 'initialized' }] })
    expect(server.queryByRole('status')).toBeNull()
    expect(server.getByText('读文件')).toBeVisible()
    expect(server.getByText('local')).toBeVisible()
  })

  it('单台服务器也能定位匹配工具，清空搜索后恢复原折叠状态', async () => {
    mcpList.mockResolvedValue([{ name: 'fs', tools }])
    renderPanel()
    const search = await screen.findByRole('searchbox')
    const server = within(screen.getByRole('region'))
    const toggle = server.getByRole('button', { name: /fs/ })
    expect(server.getByRole('button', { name: 'read' })).toBeVisible()
    expect(server.getByText(/write/)).toBeVisible()
    fireEvent.click(toggle)
    expect(server.queryByRole('button', { name: 'read' })).toBeNull()
    fireEvent.change(search, { target: { value: '读文件' } })
    expect(server.getByRole('button', { name: 'read' })).toBeVisible()
    expect(server.queryByText(/write/)).toBeNull()
    fireEvent.change(search, { target: { value: '' } })
    expect(server.queryByRole('button', { name: 'read' })).toBeNull()
  })

  it('刷新失败时保留上次的服务器与工具', async () => {
    mcpList.mockResolvedValueOnce([{ name: 'fs', tools }]).mockRejectedValueOnce(new Error('offline'))
    renderPanel()
    const tool = await screen.findByRole('button', { name: 'read' })
    fireEvent.click(screen.getByRole('button', { name: '刷新列表' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('offline')
    expect(tool).toBeVisible()
  })
})
