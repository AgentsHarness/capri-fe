import { connectedRuntime } from '../../test/runtime'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import type { ScrollEntry, ToolCall } from '../../api/types'
import { useChatStore } from '../../store/chat'
import { useUiStore } from '../../store/ui'
import { fillAllLiteTurns } from '../../store/chat/historyFill'
import { usePromptQueue } from '../../store/promptQueue'
import { ContextChip, GoalChip, LiteFillChip, McpChip, RunningTasksBar, SessionCostChip } from './StatusChips'
import { WorkspaceBar } from './WorkspaceBar'
import { SPINNER_FRAMES } from '../../theme/glyphs'

vi.mock('../../store/chat/historyFill', async (importOriginal) => {
  const mod = await importOriginal<typeof import('../../store/chat/historyFill')>()
  return { ...mod, fillAllLiteTurns: vi.fn() }
})

/**
 * TopBar 的 lite 补全进度图标：有 lite 行欠着正文才出现，补齐 / 非 lite 页
 * 一律不渲染；点在途转 spinner；点击催发排队中的补全。
 */
function liteRow(over: Partial<ScrollEntry> = {}): ScrollEntry {
  return {
    id: 't1',
    kind: 'tool',
    title: 'Execute `ls -la`',
    kindName: 'execute',
    verb: 'Ran',
    status: 'completed',
    expanded: true,
    toolCallId: 'tc-1',
    msgSeq: 1,
    msgSeqEnd: 2,
    liteOmitted: 4096,
    raw: {
      toolCallId: 'tc-1',
      kind: 'execute',
      status: 'completed',
      rawOutput: { Bash: { output: { omitted: 4096 } } },
      _meta: { lite: { omitted: 4096, fields: ['rawOutput.output'] } },
    } as unknown as ToolCall,
    ...over,
  } as ScrollEntry
}

beforeEach(() => {
  vi.clearAllMocks()
  useChatStore.setState({
    entries: [],
    liteFillBusy: undefined,
    ...connectedRuntime('grok', { contextUsage: true, 'grok.scheduler': true }), conn: 'ready',
    sessionId: 's1',
    cwd: '/w',
  })
  useUiStore.setState({
    overlay: null,
    tasksBarOpen: false,
    queuePanelOpen: true,
  })
})

describe('LiteFillChip', () => {
  it('lite 页还有欠着正文的行 → 显示菱形 + 行数', () => {
    useChatStore.setState({ entries: [liteRow()] })
    render(<LiteFillChip />)
    const btn = screen.getByRole('button', { name: /精简回放：1 行工具正文待补全/ })
    expect(btn.textContent).toContain('1')
    expect(btn.querySelector('svg.lucide-diamond')).not.toBeNull()
  })

  it('全部补齐 → 不渲染', () => {
    useChatStore.setState({
      entries: [liteRow({ liteState: 'filled', liteOmitted: undefined })],
    })
    const { container } = render(<LiteFillChip />)
    expect(container).toBeEmptyDOMElement()
  })

  // 图标只看「有没有行欠着正文」：开关关掉后重进会话时条目不带 lite
  // 字段，自然也不显示。
  it('只要还有欠正文的行就显示', () => {
    useChatStore.setState({ entries: [liteRow()] })
    render(<LiteFillChip />)
    expect(screen.getByRole('button', { name: /精简回放：1 行工具正文待补全/ })).toBeTruthy()
  })

  it('开关关掉后的重进（条目不带 lite 字段）→ 不渲染', () => {
    const plain = liteRow({ liteOmitted: undefined, raw: { toolCallId: 'tc-1', kind: 'execute', status: 'completed', rawOutput: { Bash: { output: 'total 8' } } } as unknown as ToolCall })
    useChatStore.setState({ entries: [plain] })
    const { container } = render(<LiteFillChip />)
    expect(container).toBeEmptyDOMElement()
  })

  it('补全在途 → 图标转自转 loader', () => {
    useChatStore.setState({ entries: [liteRow()], liteFillBusy: 1 })
    render(<LiteFillChip />)
    const btn = screen.getByRole('button', { name: /精简回放：1 行工具正文待补全/ })
    const icon = btn.querySelector('svg.lucide-loader-circle')
    expect(icon).not.toBeNull()
    expect(icon?.classList.contains('animate-spin')).toBe(true)
  })

  it('有失败行 → 叉号 + 警告色，点击照样催发排队', () => {
    useChatStore.setState({
      entries: [liteRow({ liteState: 'error' })],
    })
    render(<LiteFillChip />)
    const btn = screen.getByRole('button', { name: /精简回放：1 行工具正文待补全/ })
    expect(btn.querySelector('svg.lucide-x')).not.toBeNull()
    expect(btn.className).toContain('text-gn-warning')
    fireEvent.click(btn)
    expect(vi.mocked(fillAllLiteTurns)).toHaveBeenCalledTimes(1)
  })

  it('目录跳转在飞 → 同一芯片显示「跳转 N/M」+ spinner，不抢占 ◇ 待补全', () => {
    useChatStore.setState({
      historyJumpProgress: { current: 2, total: 5 },
    })
    const { container } = render(<LiteFillChip />)
    const chip = screen.getByLabelText('跳转中：第 2/5 轮')
    expect(chip.textContent).toContain('跳转 2/5')
    const glyph = chip.querySelector('span')?.textContent ?? ''
    expect(SPINNER_FRAMES).toContain(glyph)
    expect(container.querySelector('button')).toBeNull()
  })

  it('跳转落地、仍有 lite 行 → 芯片回到 ◇N 待补全', () => {
    useChatStore.setState({
      historyJumpProgress: undefined,
      entries: [liteRow()],
    })
    render(<LiteFillChip />)
    expect(screen.getByRole('button', { name: /精简回放：1 行工具正文待补全/ })).toBeTruthy()
  })
})

/**
 * 芯片单独渲染通过不代表它在真实芯片簇里（那一簇在 WorkspaceBar，由
 * Scrollback 挂上去）。挂整个 WorkspaceBar 断言位置。
 */
describe('LiteFillChip 在 WorkspaceBar 簇里的位置', () => {
  it('出现在 context chip 之前', () => {
    useChatStore.setState({
      hostId: 'h', runtimeHost: 'h', conn: 'ready',
      entries: [liteRow()],
      usage: { used: 12000, size: 200000 },
    })
    render(<WorkspaceBar />)
    const lite = screen.getByRole('button', { name: /精简回放：1 行工具正文待补全/ })
    const context = screen.getByRole('button', { name: /上下文 6% · 打开 \/context 明细/ })
    // 文档顺序：lite 在 context 之前。
    expect(
      !!(lite.compareDocumentPosition(context) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true)
  })

  it('补齐之后芯片簇里就没有它了', () => {
    useChatStore.setState({
      entries: [liteRow({ liteState: 'filled', liteOmitted: undefined })],
      usage: { used: 12000, size: 200000 },
    })
    render(<WorkspaceBar />)
    expect(screen.queryByRole('button', { name: /精简回放/ })).toBeNull()
  })
})

it('Goal 计时在切回前台时补上后台经过的时间', () => {
  vi.useFakeTimers()
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
  const previous = useChatStore.getState().goalReceivedAt
  useChatStore.setState({ goalReceivedAt: Date.now() })
  const view = render(<GoalChip goalState={{ status: 'active', elapsed_ms: 12000 }} readonly />)
  try {
    act(() => vi.advanceTimersByTime(3000))
    expect(view.container).toHaveTextContent('15s')
    visibility.mockReturnValue('hidden')
    fireEvent(document, new Event('visibilitychange'))
    act(() => vi.advanceTimersByTime(2000))
    visibility.mockReturnValue('visible')
    fireEvent(document, new Event('visibilitychange'))
    expect(view.container).toHaveTextContent('17s')
    act(() => vi.advanceTimersByTime(1000))
    expect(view.container).toHaveTextContent('18s')
  } finally {
    view.unmount()
    useChatStore.setState({ goalReceivedAt: previous })
    visibility.mockRestore()
    vi.useRealTimers()
  }
})

describe('RunningTasksBar — 子代理展示', () => {
  it('带 model 和 reasoningEffort 时正确渲染 model(effort)', () => {
    const subEntry: ScrollEntry = {
      id: 'sub-row-1',
      kind: 'subagent',
      title: 'reviewer',
      status: 'started',
      running: true,
      model: 'grok-4',
      reasoningEffort: 'high',
      subagentId: 'sa-1',
    }
    render(
      <RunningTasksBar
        entries={[subEntry]}
        topTasks={[]}
        open={true}
      />,
    )
    expect(screen.getByText('(grok-4(high))')).toBeInTheDocument()
  })

  it('访客只读：任务行可点开日志，但 kill / cancel / 调度任务删除都不出现', () => {
    const subEntry: ScrollEntry = {
      id: 'sub-row-1',
      kind: 'subagent',
      title: 'reviewer',
      status: 'started',
      running: true,
      subagentId: 'sa-1',
    }
    const bgEntry: ScrollEntry = {
      id: 'bg-row-1',
      kind: 'bg_task',
      title: 'npm run build',
      status: 'started',
      running: true,
      taskId: 't-1',
    }
    useChatStore.setState({
      scheduledTasks: [
        { taskId: 's1', prompt: 'scheduled prompt', interval: '5m' },
      ] as never,
    })
    const openViewer = vi.fn()
    useChatStore.setState({ openViewer })
    const { container } = render(
      <RunningTasksBar
        entries={[subEntry, bgEntry]}
        topTasks={[{ taskId: 'top-1', title: 'top task' }] as never}
        open={true}
        readonly
      />,
    )
    // 只读视图里状态照旧可读、行照旧可点开日志
    expect(container.textContent).toContain('reviewer')
    expect(container.textContent).toContain('npm run build')
    expect(container.textContent).toContain('scheduled prompt')
    fireEvent.click(screen.getByText('npm run build'))
    expect(openViewer).toHaveBeenCalledWith('bg-row-1')
    // 写入口一个都不剩
    expect(screen.queryByRole('button', { name: /cancel/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /kill/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /删除/ })).toBeNull()
  })

  it('点击 Loop 行打开详情弹窗，删除从弹窗触发并关闭', () => {
    const originalDelete = useChatStore.getState().deleteScheduledTask
    const deleteScheduledTask = vi.fn(async () => {})
    useChatStore.setState({
      scheduledTasks: [
        {
          taskId: 's-detail',
          prompt: '每天检查上游镜像',
          interval: 'every 1 day',
          nextFireAt: '2026-11-19T16:16:00',
        },
      ] as never,
      deleteScheduledTask,
    })
    try {
      render(<RunningTasksBar entries={[]} topTasks={[]} open />)
      fireEvent.click(
        screen.getByRole('button', { name: /查看调度任务详情/ }),
      )
      const dialog = screen.getByRole('dialog', { name: '调度任务详情' })
      expect(within(dialog).getByText('每天检查上游镜像')).toBeInTheDocument()
      expect(within(dialog).getByText(/every 1 day/)).toBeInTheDocument()
      fireEvent.click(within(dialog).getByRole('button', { name: /删除/ }))
      expect(deleteScheduledTask).toHaveBeenCalledWith('s-detail')
      expect(
        screen.queryByRole('dialog', { name: '调度任务详情' }),
      ).toBeNull()
    } finally {
      useChatStore.setState({ deleteScheduledTask: originalDelete })
    }
  })
})

describe('访客只读芯片', () => {
  it('待办 / 队列 / 运行计数 / MCP 都可点（只展开只读面板）', () => {
    const subEntry: ScrollEntry = {
      id: 'sub-row-1',
      kind: 'subagent',
      title: 'reviewer',
      status: 'started',
      running: true,
      subagentId: 'sa-1',
    }
    useChatStore.setState({
      mcpServers: [{ name: 's1', status: 'ready' }],
      todos: [{ id: 't1', content: 'do it', status: 'in_progress' }] as never,
      entries: [subEntry],
    })
    usePromptQueue.setState({
      queue: [{ id: 'q1', text: 'later' }] as never,
      sessionId: 's1',
    })
    // 队列条默认展开；先收起才验证「点开」这一侧。
    useUiStore.setState({ queuePanelOpen: false, tasksBarOpen: true })
    const { container } = render(<WorkspaceBar guest />)
    // 读数都在
    expect(container.textContent).toContain('1')
    expect(container.textContent).toContain('MCP(1/1)')
    expect(container.textContent).toContain('0/1')
    expect(container.textContent).toContain('+1')
    // 运行计数：任务条已随「有任务」自动展开，点一次收起、再点展开
    fireEvent.click(document.querySelector('button[aria-controls="running-tasks-bar"][aria-expanded="true"]')!)
    expect(useUiStore.getState().tasksBarOpen).toBe(false)
    fireEvent.click(document.querySelector('button[aria-controls="running-tasks-bar"][aria-expanded="false"]')!)
    expect(useUiStore.getState().tasksBarOpen).toBe(true)
    // 队列：点开/收起内联队列条
    fireEvent.click(screen.getByTitle(/展开排队消息/))
    expect(useUiStore.getState().queuePanelOpen).toBe(true)
    fireEvent.click(screen.getByTitle(/收起排队消息/))
    expect(useUiStore.getState().queuePanelOpen).toBe(false)
    // 待办：点击弹出只读列表（dropdown，不再撑开滚动区高度），再点收起
    fireEvent.click(screen.getByTitle('待办进度'))
    expect(screen.getByText('do it')).toBeInTheDocument()
    expect(screen.getByText('todo · 0/1 完成')).toBeInTheDocument()
    fireEvent.click(screen.getByTitle('待办进度'))
    expect(screen.queryByText('do it')).toBeNull()
    // MCP 仍是只读读数，不打开面板
    expect(screen.queryByTitle(/点击打开 MCP 面板/)).toBeNull()
  })

  it('访客仍可点 lite 补全芯片（只读拉取）', () => {
    useChatStore.setState({
      entries: [liteRow()],
    })
    render(<WorkspaceBar guest />)
    const lite = screen.getByRole('button', { name: /精简回放：1 行工具正文待补全/ })
    fireEvent.click(lite)
    expect(fillAllLiteTurns).toHaveBeenCalled()
  })
})

describe('McpChip', () => {
  it('无 MCP 服务器时返回 null', () => {
    useChatStore.setState({ mcpServers: [] })
    const { container } = render(<McpChip onOpen={vi.fn()} />)
    expect(container).toBeEmptyDOMElement()
  })
  it('渲染 inline-flex 单行纯文本排版与已连接计数', () => {
    const onOpen = vi.fn()
    useChatStore.setState({
      mcpServers: [
        { name: 's1', status: 'ready' },
        { name: 's2', status: 'failed' },
        { name: 'disabled', status: 'ready', enabled: false },
      ],
    })
    render(<McpChip onOpen={onOpen} />)
    const btn = screen.getByTitle(/MCP 服务器 1\/3 已连接/)
    expect(btn).toBeInTheDocument()
    expect(btn.className).toContain('inline-flex')
    expect(btn.className).toContain('items-center')
    expect(btn.textContent).toBe('MCP(1/3)')
    fireEvent.click(btn)
    expect(onOpen).toHaveBeenCalledTimes(1)
  })
})

describe('ContextChip', () => {
  it('agent 自报百分比优先于 used/size 推算（size 可能是模型目录猜测值）', () => {
    render(<ContextChip used={100} size={1000} agentPct={42} thresholdPct={85} />)
    const chip = screen.getByTitle(/上下文 42% \(100 \/ 1.0K\) · 自动压缩阈值 85%/)
    expect(chip.textContent).toBe('100/1.0K')
  })

  it('无自报百分比时按 used/size 推算', () => {
    render(<ContextChip used={500} size={1000} />)
    expect(screen.getByTitle(/上下文 50% \(500 \/ 1.0K\)/)).toBeInTheDocument()
  })
})

describe('SessionCostChip', () => {
  it('无快照 / 费用低于 $0.005 → 不渲染（TUI status-line cost 阈值）', () => {
    useChatStore.setState({ sessionStatus: undefined })
    const { container } = render(<SessionCostChip />)
    expect(container).toBeEmptyDOMElement()

    useChatStore.setState({ sessionStatus: { totalCostUsd: 0.001 } })
    const low = render(<SessionCostChip />)
    expect(low.container).toBeEmptyDOMElement()
  })

  it('渲染四位小数费用，tooltip 带 attach 起的墙钟', () => {
    useChatStore.setState({
      sessionStatus: { totalCostUsd: 0.1234, totalDurationMs: 83_000 },
    })
    render(<SessionCostChip />)
    const chip = screen.getByTitle(/会话费用 \$0\.1234 · 已运行 1m/)
    expect(chip.textContent).toBe('$0.1234')
  })
})


