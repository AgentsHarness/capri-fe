import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { transport } from '../../api/client'
import { useChatStore } from '../../store/chat'
import { connectedRuntime } from '../../test/runtime'
import { useUiStore } from '../../store/ui'
import { SessionInfoModal } from './SessionInfoModal'

vi.mock('../../api/client', () => ({
  transport: {
    sessionInfo: vi.fn(),
    sessionInfoExt: vi.fn(),
    status: vi.fn(),
    onEvent: vi.fn(),
  },
}))

const hostMock = vi.mocked(transport.sessionInfo)
const extMock = vi.mocked(transport.sessionInfoExt)
const statusMock = vi.mocked(transport.status)

const HOST = {
  busy: false,
  sessionId: 'sess-42',
  title: 'My session',
  cwd: '/tmp/proj',
  hostId: 'h',
  runtimeId: 'grok',
  hostName: 'mac',
  homeDir: '/tmp',
}

beforeEach(() => {
  useChatStore.setState({
    ...connectedRuntime('grok', { sessionInfo: true, contextUsage: true, deviceAgentDisplay: true }),
    conn: 'ready',
    sessionId: HOST.sessionId,
    sessions: [],
    deviceAgent: undefined,
  })
  useUiStore.setState({ overlay: { kind: 'session-info' } })
  hostMock.mockReset().mockResolvedValue({ ...HOST })
  extMock.mockReset().mockResolvedValue({})
  statusMock.mockReset().mockResolvedValue({})
})

describe('SessionInfoModal', () => {
  it('有名册时先展示摘要，用户展开后再读取当前会话明细', async () => {
    useChatStore.setState({ sessions: [{ ...HOST }] })
    extMock.mockResolvedValue({ conversationId: 'active-detail' })
    render(<SessionInfoModal />)
    expect(await screen.findByText('My session')).toBeInTheDocument()
    expect(hostMock).not.toHaveBeenCalled()
    expect(statusMock).not.toHaveBeenCalled()
    expect(extMock).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '查看运行时明细' }))
    expect(await screen.findByText('active-detail')).toBeInTheDocument()
    expect(extMock).toHaveBeenCalledWith({ sessionId: 'sess-42' })
  })

  it('未打开 → 不渲染', () => {
    useUiStore.setState({ overlay: null })
    const { container } = render(<SessionInfoModal />)
    expect(container.firstChild).toBeNull()
  })

  it('两份请求都显式带上当前 sessionId', async () => {
    render(<SessionInfoModal />)
    await waitFor(() => {
      expect(hostMock).toHaveBeenCalledWith('sess-42')
      expect(extMock).toHaveBeenCalledWith({ sessionId: 'sess-42' })
    })
  })

  it('agent 侧行有数据时渲染：Conversation ID / API Backend / Turn', async () => {
    extMock.mockResolvedValue({
      conversationId: 'conv-9',
      apiBackend: 'gateway',
      turnIndex: 7,
      model: 'grok-x',
    })
    render(<SessionInfoModal />)
    await screen.findByText('conv-9')
    expect(screen.getByText('conversation id')).toBeInTheDocument()
    expect(screen.getByText('gateway')).toBeInTheDocument()
    expect(screen.getByText('turn')).toBeInTheDocument()
    expect(screen.getByText('7')).toBeInTheDocument()
  })

  it('agent 快照字段缺失 → 只渲染 host 行，不崩', async () => {
    extMock.mockResolvedValue({})
    render(<SessionInfoModal />)
    await screen.findByText('My session')
    expect(screen.getByText('sess-42')).toBeInTheDocument()
    expect(screen.queryByText('conversation id')).not.toBeInTheDocument()
    expect(screen.queryByText('api backend')).not.toBeInTheDocument()
    expect(screen.queryByText('turn')).not.toBeInTheDocument()
    // status 空快照 → 无 Shell version 行。
    expect(screen.queryByText('shell version')).not.toBeInTheDocument()
  })

  it('agent 快照请求失败 → 降级提示 + host 行照常显示（不整弹窗报错）', async () => {
    extMock.mockRejectedValue(new Error('agent down'))
    render(<SessionInfoModal />)
    await screen.findByText(/agent 快照获取失败/)
    expect(screen.getByText('My session')).toBeInTheDocument()
    expect(screen.queryByText('重试')).not.toBeInTheDocument()
  })

  it('host 请求失败 → 错误 + 重试成功', async () => {
    hostMock.mockRejectedValueOnce(new Error('boom'))
    render(<SessionInfoModal />)
    await screen.findByText('boom')
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await screen.findByText('My session')
  })

  it('点击标题栏关闭图标后卸载弹窗并清空 overlay', async () => {
    render(<SessionInfoModal />)
    await screen.findByText('My session')
    const close = screen.getByRole('button', { name: '关闭' })
    fireEvent.click(close.querySelector('svg')!)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(useUiStore.getState().overlay).toBeNull()
  })

  it('header tab → 打开 context 弹窗并关掉自己', async () => {
    render(<SessionInfoModal />)
    await screen.findByText('My session')
    fireEvent.click(screen.getByRole('tab', { name: 'Context usage' }))
    expect(useUiStore.getState().overlay?.kind).toBe('context')
  })

  it('Model 行：catalog name 优先于 resolved', async () => {
    extMock.mockResolvedValue({
      model: 'grok-x',
      modelDisplayName: 'Grok Name',
      resolvedModelId: 'r-1',
    })
    render(<SessionInfoModal />)
    await screen.findByText('Grok Name')
    expect(screen.queryByText(/grok-x/)).not.toBeInTheDocument()
  })

  it('Model 行按设备公开的 showResolvedModel 展示解析结果', async () => {
    extMock.mockResolvedValue({ model: 'grok-x', resolvedModelId: 'r-1' })
    const { unmount } = render(<SessionInfoModal />)
    await screen.findByText('grok-x (r-1)')
    unmount()
    useChatStore.setState({ deviceAgent: { showResolvedModel: false } })
    render(<SessionInfoModal />)
    await screen.findByText('grok-x')
    expect(screen.queryByText('grok-x (r-1)')).not.toBeInTheDocument()
  })

  it('Model Hash 行仅在 showModelFingerprint 时渲染', async () => {
    extMock.mockResolvedValue({ modelFingerprint: 'fp-1', showModelFingerprint: true })
    const { unmount } = render(<SessionInfoModal />)
    await screen.findByText('fp-1')
    unmount()
    extMock.mockResolvedValue({ modelFingerprint: 'fp-1' })
    render(<SessionInfoModal />)
    await screen.findByText('My session')
    expect(screen.queryByText('fp-1')).not.toBeInTheDocument()
  })

  it('Shell version 行复用 hello 的 agentDisplay', async () => {
    useChatStore.setState({ deviceAgent: { version: '0.3.1' } })
    render(<SessionInfoModal />)
    await screen.findByText('0.3.1')
    expect(screen.getByText('shell version')).toBeInTheDocument()
  })

  it('Context 行优先用 agent 快照（与 TUI 同源），host 缓存只兜底', async () => {
    // host 缓存会被不落盘的 available_commands_update 刷新，agent 快照才是
    // 实时估值：两者都给时必须以快照为准。
    hostMock.mockResolvedValue({
      ...HOST,
      contextUsed: 114_884,
      contextSize: 1_000_000,
    } as never)
    extMock.mockResolvedValue({ context: { used: 118_007, total: 1_000_000 } } as never)
    render(<SessionInfoModal />)
    await screen.findByText(/118K \/ 1\.0M \(12%\)/)
    expect(screen.queryByText(/115K/)).not.toBeInTheDocument()
  })

  it('agent 快照缺 context → 退回 host 缓存渲染 Context 行', async () => {
    hostMock.mockResolvedValue({
      ...HOST,
      contextUsed: 500,
      contextSize: 2000,
    } as never)
    extMock.mockResolvedValue({} as never)
    render(<SessionInfoModal />)
    await screen.findByText(/500 \/ 2\.0K \(25%\)/)
  })
})
