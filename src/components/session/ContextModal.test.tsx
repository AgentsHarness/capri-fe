import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import { transport } from '../../api/client'
import { useChatStore } from '../../store/chat'
import { workspaceScope } from '../../store/chat/workspace'
import { connectedRuntime } from '../../test/runtime'
import { useUiStore } from '../../store/ui'
import { ContextModal } from './ContextModal'

vi.mock('../../api/client', () => ({
  transport: {
    sessionInfoExt: vi.fn(),
    onEvent: vi.fn(),
  },
}))

const extMock = vi.mocked(transport.sessionInfoExt)

beforeEach(() => {
  useChatStore.setState({
    ...connectedRuntime('grok', { contextUsage: true, sessionUsage: true, sessionInfo: true }),
    conn: 'ready',
    sessionId: 's1',
    cwd: undefined,
    sessions: [{ sessionId: 's1', runtimeId: 'grok' }],
    usage: undefined,
    models: [],
    currentModelId: undefined,
    modelName: undefined,
    modelCatalogScope: undefined,
  })
  useUiStore.setState({ overlay: { kind: 'context' } })
  extMock.mockReset()
})

describe('ContextModal', () => {
  it('只提供窗口总量的运行时显示实际占用，不推断分类或压缩阈值', async () => {
    extMock.mockResolvedValue({ context: { used: 30, total: 120, messageCount: 7 } })
    render(<ContextModal />)
    await screen.findByText(/30 \/ 120 tokens \(25.00%\)/)
    expect(screen.getByText('90 tokens · 75.0%')).toBeInTheDocument()
    expect(screen.queryByText(/Reasoning & overhead|System prompt|Auto-compact/)).toBeNull()
  })

  it('压缩后未知值与零占用分开显示', async () => {
    extMock.mockResolvedValue({ context: { used: null, total: 128000 } })
    render(<ContextModal />)
    await screen.findByText(/当前用量待更新.*128K/)
    expect(screen.queryByText(/0\.00%/)).toBeNull()
  })

  it('未打开 → 不渲染', () => {
    useUiStore.setState({ overlay: null })
    const { container } = render(<ContextModal />)
    expect(container.firstChild).toBeNull()
  })

  it('加载中 → 加载提示', () => {
    extMock.mockReturnValue(new Promise(() => {}))
    render(<ContextModal />)
    expect(screen.getByText('加载中…')).toBeInTheDocument()
  })

  it('完整数据 → 总量/模型/分段条/图例行/auto-compact', async () => {
    extMock.mockResolvedValue({
      sessionId: 's1',
      cwd: '/tmp',
      model: 'grok',
      modelDisplayName: 'super grok',
      context: {
        used: 60_000,
        total: 100_000,
        systemPromptTokens: 10_000,
        messageTokens: 40_000,
        toolDefinitionsCount: 5,
        toolDefinitionsTokens: 2_000,
        compactionCount: 2,
        turnCount: 2,
        toolCallCount: 3,
        messageCount: 2,
        freeTokens: 38_000,
        usagePct: 60,
        autoCompactThresholdPercent: 85,
        usageCategories: [
          { label: 'web', tokens: 1000, detail: 'x' },
          // 1.0.9+ agent 新增类别（usage_categories 的 AGENTS.md 行）：
          // FE 按通用行渲染，不依赖枚举。
          { label: 'AGENTS.md', tokens: 2000, detail: '1 file(s)' },
        ],
      },
    })
    render(<ContextModal />)
    await screen.findByText(/60K \/ 100K tokens \(60\.00%\)/)
    expect(screen.getByText(/super grok/)).toBeInTheDocument()
    expect(screen.getByText(/compacted ×2/)).toBeInTheDocument()
    expect(screen.getByText('System prompt')).toBeInTheDocument()
    expect(screen.getByText('Messages')).toBeInTheDocument()
    expect(screen.getByText('Reasoning & overhead')).toBeInTheDocument()
    expect(screen.getByText('Free')).toBeInTheDocument()
    // 图例行：System 10K · Messages 40K · overhead 10K · Free 38K
    expect(screen.getAllByText('10K tokens · 10.0%').length).toBe(2)
    expect(screen.getByText('40K tokens · 40.0%')).toBeInTheDocument()
    expect(screen.getByText('38K tokens · 38.0%')).toBeInTheDocument()
    // info 行：工具定义 detail
    expect(screen.getByText('5 tools')).toBeInTheDocument()
    expect(screen.getByText('web')).toBeInTheDocument()
    expect(screen.getByText('AGENTS.md')).toBeInTheDocument()
    // auto-compact 未触发
    expect(screen.getByText(/Auto-compact at 85% · ~25K tokens remaining/)).toBeInTheDocument()
  })

  it('usagePct ≥ 阈值 → triggered 文案', async () => {
    extMock.mockResolvedValue({
      context: {
        used: 90_000,
        total: 100_000,
        systemPromptTokens: 10_000,
        messageTokens: 40_000,
        freeTokens: 10_000,
        usagePct: 90,
        autoCompactThresholdPercent: 85,
      },
    })
    render(<ContextModal />)
    await screen.findByText(/Auto-compact triggers next turn \(at 85%\)/)
    // 超过总容量时 pct 夹到 100
    expect(screen.getByText(/\(90\.00%\)/)).toBeInTheDocument()
  })

  it('used > total → pct2 夹取到 100', async () => {
    extMock.mockResolvedValue({
      context: { used: 200_000, total: 100_000, usagePct: 0 },
    })
    render(<ContextModal />)
    await screen.findByText(/\(100\.00%\)/)
  })

  it('无 context 字段 → 暂无上下文明细', async () => {
    extMock.mockResolvedValue({ model: 'grok' })
    render(<ContextModal />)
    await screen.findByText('暂无上下文明细（会话未就绪或宿主未返回 context）')
  })

  it('返回数组等脏数据 → 防御性降级', async () => {
    extMock.mockResolvedValue([] as never)
    render(<ContextModal />)
    await screen.findByText('暂无上下文明细（会话未就绪或宿主未返回 context）')
  })

  it('请求失败 → 错误 + 重试成功', async () => {
    extMock.mockRejectedValueOnce(new Error('boom'))
    extMock.mockResolvedValueOnce({
      model: 'grok',
      context: { used: 10, total: 100, usagePct: 10 },
    })
    render(<ContextModal />)
    await screen.findByText('boom')
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await screen.findByText(/10 \/ 100 tokens \(10\.00%\)/)
  })

  it('明细仍在加载时点击关闭按钮也能退出', () => {
    extMock.mockImplementation(() => new Promise(() => {}))
    render(<ContextModal />)
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(useUiStore.getState().overlay).toBeNull()
  })

  it('Esc / 背景点击关闭', async () => {
    extMock.mockResolvedValue({})
    render(<ContextModal />)
    await waitFor(() => expect(extMock).toHaveBeenCalled())
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(useUiStore.getState().overlay).toBeNull()

    act(() => {
      useUiStore.setState({ overlay: { kind: 'context' } })
    })
    const dialog = await screen.findByRole('dialog', { name: 'context usage' })
    fireEvent.mouseDown(dialog)
    expect(useUiStore.getState().overlay).toBeNull()
  })

  it('header tab → 打开 session info 弹窗并关掉自己', async () => {
    extMock.mockResolvedValue({})
    render(<ContextModal />)
    await waitFor(() => expect(extMock).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('tab', { name: 'Session info' }))
    expect(useUiStore.getState().overlay?.kind).toBe('session-info')
  })

  it('header tab → 打开 session usage 弹窗并关掉自己', async () => {
    extMock.mockResolvedValue({})
    render(<ContextModal />)
    await waitFor(() => expect(extMock).toHaveBeenCalled())
    fireEvent.click(screen.getByRole('tab', { name: 'Session usage' }))
    expect(useUiStore.getState().overlay?.kind).toBe('session-usage')
  })

  it('关闭后旧请求结果不落地（seq 守卫）', async () => {
    let resolveLater!: (v: unknown) => void
    extMock.mockReturnValue(new Promise((r) => (resolveLater = r)))
    const { unmount } = render(<ContextModal />)
    expect(extMock).toHaveBeenCalledTimes(1)
    unmount()
    // 重新打开发新请求
    extMock.mockResolvedValue({ model: 'grok' })
    const second = render(<ContextModal />)
    await waitFor(() => expect(extMock).toHaveBeenCalledTimes(2))
    // 旧请求迟到 → 丢弃
    resolveLater({ model: 'old', context: { used: 5, total: 100, usagePct: 5 } })
    await waitFor(() => {
      expect(second.queryByText('暂无上下文明细（会话未就绪或宿主未返回 context）')).toBeInTheDocument()
    })
  })

  it('锁定当前会话：sessionId 随请求带上', async () => {
    useChatStore.setState({ sessionId: 'sess-42', sessions: [{ sessionId: 'sess-42', runtimeId: 'grok' }] })
    extMock.mockResolvedValue({ model: 'grok' })
    render(<ContextModal />)
    await waitFor(() =>
      expect(extMock).toHaveBeenCalledWith({ sessionId: 'sess-42' }),
    )
  })

  it('footer 统计行：Turns · Tool calls · Compactions', async () => {
    extMock.mockResolvedValue({
      context: {
        used: 60_000,
        total: 100_000,
        usagePct: 60,
        turnCount: 5,
        toolCallCount: 12,
        compactionCount: 1,
      },
    })
    render(<ContextModal />)
    await screen.findByText(/Turns: 5 · Tool calls: 12 · Compactions: 1/)
  })

  it('usageCategories 非数组 → 忽略', async () => {
    extMock.mockResolvedValue({
      context: {
        used: 100,
        total: 1000,
        usageCategories: 'nope',
      } as never,
    })
    render(<ContextModal />)
    await screen.findByText(/100 \/ 1\.0K tokens \(10\.00%\)/)
  })

  it('接口未返回有效窗口大小时回退到 store.usage.size（与 ContextChip 一致）', async () => {
    useChatStore.setState({ usage: { used: 18_000, size: 258_000 } })
    extMock.mockResolvedValue({
      model: 'deepseek-flash',
      context: { used: 18_000, total: 0, messageCount: 4 },
    })
    render(<ContextModal />)
    await screen.findByText(/18K \/ 258K tokens \(6\.98%\)/)
    expect(screen.getByText('240K tokens · 93.0%')).toBeInTheDocument()
    expect(screen.queryByText(/窗口大小未知/)).toBeNull()
  })

  it('store.usage.size 缺失或非正时回退到当前模型的 activeContextWindow', async () => {
    useChatStore.setState({
      ...connectedRuntime('agy', { contextUsage: true, sessionUsage: true, sessionInfo: true, modelCatalog: true }),
      conn: 'ready',
      sessionId: 's1',
      cwd: '/tmp/proj',
      sessions: [{ sessionId: 's1', runtimeId: 'agy', cwd: '/tmp/proj' }],
      usage: { used: 13_000, size: 0 },
      currentModelId: 'gemini-helium',
      models: [{ modelId: 'gemini-helium', name: 'Gemini Helium', contextWindow: 1_000_000 }],
    })
    useChatStore.setState({ modelCatalogScope: workspaceScope(useChatStore.getState()) })
    extMock.mockResolvedValue({
      model: 'gemini-helium',
      context: { used: 13_000, total: -1, autoCompactThresholdPercent: 85 },
    })
    render(<ContextModal />)
    await screen.findByText(/13K \/ 1\.0m tokens \(1\.30%\)/)
    expect(screen.getByText('987K tokens · 98.7%')).toBeInTheDocument()
    expect(screen.getByText(/Auto-compact at 85% · ~837K tokens remaining/)).toBeInTheDocument()
  })

  it('回退窗口生效时也会正确触发 auto-compact 与待更新提示', async () => {
    useChatStore.setState({ usage: { used: 230_000, size: 258_000 } })
    extMock.mockResolvedValueOnce({
      context: { used: 230_000, total: 0, autoCompactThresholdPercent: 85 },
    })
    const { unmount } = render(<ContextModal />)
    await screen.findByText(/230K \/ 258K tokens \(89\.15%\)/)
    expect(screen.getByText(/Auto-compact triggers next turn \(at 85%\)/)).toBeInTheDocument()
    unmount()

    extMock.mockResolvedValueOnce({
      context: { used: null, total: 0 },
    })
    render(<ContextModal />)
    await screen.findByText(/当前用量待更新 · 窗口 258K tokens/)
  })

  it('接口和 store 均无有效窗口大小时保持“窗口大小未知”提示', async () => {
    extMock.mockResolvedValue({
      context: { used: 18_000, total: 0 },
    })
    render(<ContextModal />)
    await screen.findByText('已使用 18K tokens · 窗口大小未知')
  })

  it('接口返回正窗口大小时优先于 store 回退值', async () => {
    useChatStore.setState({ usage: { used: 10_000, size: 258_000 } })
    extMock.mockResolvedValue({
      context: { used: 10_000, total: 100_000, freeTokens: 85_000, usagePct: 10 },
    })
    render(<ContextModal />)
    await screen.findByText(/10K \/ 100K tokens \(10\.00%\)/)
    expect(screen.getByText('85K tokens · 85.0%')).toBeInTheDocument()
  })
})
