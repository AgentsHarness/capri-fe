import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { transport } from '../../api/client'
import { applyRuntimeStatus } from '../../store/chat/refreshRuntimes'
import { useChatStore } from '../../store/chat'
import { DraftHeading, EmptyStatePicker } from './EmptyState'

vi.mock('../../api/client', () => ({
  transport: {
    apiFetch: vi.fn(),
    runtimeModes: vi.fn(),
    workspaceGitStatus: vi.fn(),
    // worktree 现在只在发送时创建；picker 侧不该碰这个端点（用例断言）。
    workspaceWorktreeCreate: vi.fn(),
    // historyPins 在模块顶层注册 prefs_changed 监听（chat store 导入链）；
    // 本文件不测 prefs，给个 no-op。
    onEvent: vi.fn(() => () => {}),
  },
}))

vi.mock('./DirectoryPickerModal', () => ({
  DirectoryPickerModal: ({
    open,
    initial,
    onClose,
    onPick,
  }: {
    open: boolean
    initial?: string
    onClose: () => void
    onPick: (cwd: string) => void
  }) => (
    <div data-testid="dir-modal" data-open={open} data-initial={initial ?? ''}>
      <button onClick={() => onPick('/tmp/picked')}>pick</button>
      <button onClick={onClose}>close</button>
    </div>
  ),
}))

const repoRootMock = vi.mocked(transport.workspaceGitStatus)
const wtCreateMock = vi.mocked(transport.workspaceWorktreeCreate)

/** 打开「工作目录」下拉：触发器是空状态里唯一带 aria-haspopup 的按钮。 */
function openCwdMenu() {
  const trigger = screen
    .getAllByRole('button')
    .find((b) => b.getAttribute('aria-haspopup') === 'menu')
  if (!trigger) throw new Error('找不到工作目录下拉触发器')
  fireEvent.click(trigger)
  // 面板根（.gn-menu）：列表在内部滚动区，尾行「选择其他目录…」在滚动区之外。
  return document.querySelector('.gn-menu') as HTMLElement
}

/** 空状态里的工作目录触发器（有无已知目录都存在）。 */
function cwdTrigger() {
  return screen.getByRole('button', { name: /工作目录/ })
}

describe('EmptyStatePicker', () => {
  beforeEach(() => {
    useChatStore.setState({
      emptyCwd: undefined,
      emptyWorktree: false,
      emptyWorktreeLabel: undefined,
      emptyWorktreeBusy: false,
      conn: 'ready',
      hostId: 'device', runtimeHost: 'device', workspace: { version: 1, gitRead: true, worktree: true, dirs: true },
      runtimes: undefined,
      runtimeChoice: undefined,
      workspaces: [],
      sessions: [],
    })
    repoRootMock.mockReset()
    wtCreateMock.mockReset()
  })

  it('进入新对话和窗口聚焦只使用现有目录，设置页刷新后保留草稿选择', () => {
    const agent = { id: 'pi', name: 'Pi', available: true, capabilities: {} }
    const added = { ...agent, id: 'codex', name: 'Codex' }
    const status = { hostId: 'device', runtimes: [added, agent], defaultRuntimeId: 'codex' }
    const pendingModel = { modelId: 'draft' }
    useChatStore.setState({ runtimes: [agent], runtimeChoice: 'pi', emptyCwd: '/repo', pendingModel, refreshSessions: vi.fn() })
    vi.mocked(transport.apiFetch).mockClear()
    render(<DraftHeading />)
    fireEvent.focus(window)
    expect(transport.apiFetch).not.toHaveBeenCalledWith(expect.stringMatching(/^[/]api[/]runtimes/), expect.anything(), expect.anything())
    act(() => applyRuntimeStatus(status))
    expect(screen.getByRole('button', { name: 'Codex', pressed: false })).toBeEnabled()
    expect(useChatStore.getState()).toMatchObject({ runtimeChoice: 'pi', emptyCwd: '/repo', pendingModel })
  })

  it('Host 离线时保留 Agent 和目录，切换设备后不复用旧选择', () => {
    useChatStore.setState({
      runtimes: [{ id: 'pi', name: 'Pi', available: true, capabilities: {} }],
      runtimeChoice: 'pi', emptyCwd: '/repo',
    })
    render(<DraftHeading />)
    const agent = screen.getByRole('button', { name: 'Pi', pressed: true })
    expect(agent).toBeEnabled()
    act(() => useChatStore.setState({ runtimeHost: undefined, workspace: undefined }))
    expect(agent).toBeVisible()
    expect(agent).toBeDisabled()
    expect(screen.getByRole('button', { name: '更换目录' })).toBeDisabled()
    act(() => useChatStore.setState({ hostId: 'other' }))
    expect(screen.queryByRole('button', { name: 'Pi' })).toBeNull()
  })

  it('切到 Pi 清掉旧模型，保留工作区的 worktree 选项和目录', () => {
    useChatStore.setState({
      hostId: 'mac',
      runtimeHost: 'mac',
      runtimes: ['grok', 'pi'].map((id) => ({ id, name: id, available: true, capabilities: {} })),
      runtimeChoice: 'grok',
      emptyCwd: '/project',
      emptyWorktree: true,
      pendingModel: { modelId: 'grok-old' },
    })
    render(<DraftHeading />)
    fireEvent.click(screen.getByRole('button', { name: 'grok', pressed: true }))
    expect(useChatStore.getState().pendingModel).toEqual({ modelId: 'grok-old' })
    fireEvent.click(screen.getByRole('button', { name: 'pi', pressed: false }))
    expect(useChatStore.getState()).toMatchObject({
      emptyCwd: '/project',
      emptyWorktree: true,
      runtimeChoice: 'pi',
      pendingModel: undefined,
    })
  })

  it('按需读取 DSH 原生模式，选中自定义模式后切换 Agent 会清掉草稿选择', async () => {
    useChatStore.setState({
      runtimes: [
        { id: 'dsh', name: 'DSH', available: true, capabilities: { agentPresets: true, sessionModes: true } },
        { id: 'pi', name: 'Pi', available: true, capabilities: {} },
      ],
      runtimeChoice: 'dsh', sessionId: undefined, pendingMode: undefined,
    })
    vi.mocked(transport.runtimeModes).mockResolvedValueOnce({
      permission: 'auto', options: [{ value: 'auto', name: 'Auto' }], agentPreset: 'standard',
      agentPresets: [{ id: 'standard', supportsPlan: true }, { id: 'mine', name: 'My preset', supportsPlan: false }],
    })
    render(<DraftHeading />)
    expect(transport.runtimeModes).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '选择对话模式' }))
    expect(await screen.findByRole('menuitemradio', { checked: true })).toBeVisible()
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'My preset', checked: false }))
    expect(useChatStore.getState().pendingMode?.agentPreset?.id).toBe('mine')
    fireEvent.click(screen.getByRole('button', { name: 'Pi' }))
    expect(useChatStore.getState().pendingMode).toBeUndefined()
    expect(screen.queryByRole('button', { name: /对话模式/ })).toBeNull()
  })

  it('模式读取失败后重开会清掉旧错误，快速开关复用请求，刷新期间保留已有选项', async () => {
    useChatStore.setState({
      runtimes: [{ id: 'dsh', name: 'DSH', available: true, capabilities: { agentPresets: true, sessionModes: true } }],
      runtimeChoice: 'dsh', sessionId: undefined, pendingMode: undefined,
    })
    const modes = {
      permission: 'auto', options: [{ value: 'auto', name: 'Auto' }],
      agentPresets: [{ id: 'mine', name: 'My preset', supportsPlan: false }],
    }
    let finish!: (value: typeof modes) => void
    const pending = new Promise<typeof modes>(resolve => { finish = resolve })
    const read = vi.mocked(transport.runtimeModes).mockReset()
      .mockRejectedValueOnce(new DOMException('signal timed out', 'TimeoutError'))
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce({ ...modes, agentPresets: [{ id: 'new', name: 'Updated', supportsPlan: true }] })
    render(<DraftHeading />)
    const toggle = screen.getByRole('button', { name: '选择对话模式' })
    fireEvent.click(toggle)
    expect(await screen.findByRole('alert')).toHaveTextContent('超时')
    fireEvent.click(toggle)
    fireEvent.click(toggle)
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.getByRole('status')).toBeVisible()
    fireEvent.click(toggle)
    fireEvent.click(toggle)
    expect(read).toHaveBeenCalledTimes(2)
    await act(async () => finish(modes))
    fireEvent.click(toggle)
    fireEvent.click(toggle)
    expect(screen.getByRole('menuitemradio', { name: 'My preset' })).toBeVisible()
    expect(await screen.findByRole('menuitemradio', { name: 'Updated' })).toBeVisible()
  })

  it('没有已知目录 → 触发器直接打开浏览弹窗（不弹只有一个选项的下拉）', () => {
    const { container } = render(<EmptyStatePicker />)
    expect(cwdTrigger()).toHaveAttribute('aria-haspopup', 'dialog')
    fireEvent.click(cwdTrigger())
    expect(container.querySelector('[data-testid="dir-modal"]')?.getAttribute('data-open')).toBe(
      'true',
    )
    expect(container.querySelector('.gn-menu')).toBeNull()
    fireEvent.click(screen.getByText('pick'))
    expect(useChatStore.getState().emptyCwd).toBe('/tmp/picked')
  })

  it('有已知目录 → 下拉末行「选择其他目录…」打开浏览弹窗，并先收起菜单', () => {
    useChatStore.setState({ workspaces: [{ cwd: '/repo/a', label: 'a', sessions: [] }] })
    const { container } = render(<EmptyStatePicker />)
    const menu = openCwdMenu()
    fireEvent.click(within(menu).getByText('选择其他目录…'))
    expect(container.querySelector('[data-testid="dir-modal"]')?.getAttribute('data-open')).toBe(
      'true',
    )
    // 菜单在打开浏览弹窗前收起，避免两层浮层叠着。
    expect(container.querySelector('.gn-menu')).toBeNull()
  })

  it('尾行在滚动区之外：目录再多也不会被滚出面板', () => {
    // 面板高度上限挂在内部滚动区上；尾行是它的兄弟节点，常驻底部。
    useChatStore.setState({
      workspaces: Array.from({ length: 12 }, (_, i) => ({
        cwd: `/repo/${i}`,
        label: `${i}`,
        sessions: [],
      })),
    })
    render(<EmptyStatePicker />)
    const menu = openCwdMenu()
    const footer = within(menu).getByText('选择其他目录…')
    const scroller = menu.querySelector('.overflow-y-auto')
    for (const dir of within(menu).getAllByText(/^\/repo\//)) expect(scroller).toContainElement(dir)
    expect(scroller).not.toContainElement(footer)
    expect(menu).toContainElement(footer)
  })

  it('modal 中选中目录 → 写回 emptyCwd 并在触发器上显示', () => {
    useChatStore.setState({ workspaces: [{ cwd: '/repo/a', label: 'a', sessions: [] }] })
    const { container } = render(<EmptyStatePicker />)
    fireEvent.click(within(openCwdMenu()).getByText('选择其他目录…'))
    fireEvent.click(screen.getByText('pick'))
    expect(useChatStore.getState().emptyCwd).toBe('/tmp/picked')
    expect(cwdTrigger()).toHaveAccessibleName(/\/tmp\/picked/)
    expect(container.querySelector('[data-testid="dir-modal"]')).not.toBeNull()
  })

  it('modal 关闭 → onClose 收起', () => {
    const { container } = render(<EmptyStatePicker />)
    fireEvent.click(cwdTrigger())
    fireEvent.click(screen.getByText('close'))
    expect(
      container.querySelector('[data-testid="dir-modal"]')?.getAttribute('data-open'),
    ).toBe('false')
  })

  describe('工作目录下拉', () => {
    it('列出 workspace 与 live 会话的目录（去重、跳过空 cwd），点选写回 emptyCwd', () => {
      useChatStore.setState({
        workspaces: [
          {
            cwd: '/repo/a',
            label: 'a',
            sessions: [{ sessionId: 's1', cwd: '/repo/a' }],
          },
        ],
        sessions: [
          { sessionId: 's2', cwd: '/repo/b' },
          { sessionId: 's3', cwd: '/repo/a' },
          { sessionId: 's4' },
        ],
      })
      render(<EmptyStatePicker />)
      const menu = openCwdMenu()
      const items = within(menu).getAllByRole('menuitem')
      // 目录各一条 + 末尾的「选择其他目录…」。
      expect(items).toHaveLength(3)
      // 每项两行：侧边栏短名（repoNameFromCwd）+ 完整路径。
      const name = (b: HTMLElement) => b.querySelectorAll('span span')[0]?.textContent
      const path = (b: HTMLElement) => b.querySelectorAll('span span')[1]?.textContent
      expect(items.slice(0, 2).map((b) => [name(b), path(b)])).toEqual([
        ['repo-a', '/repo/a'],
        ['repo-b', '/repo/b'],
      ])
      fireEvent.click(items[1]!)
      expect(useChatStore.getState().emptyCwd).toBe('/repo/b')
      // 选完收起菜单
      expect(screen.queryByText('选择其他目录…')).toBeNull()
    })

    it('点选当前已被选中的目录也照常收起菜单', () => {
      useChatStore.setState({
        emptyCwd: '/repo/a',
        workspaces: [{ cwd: '/repo/a', label: 'a', sessions: [] }],
      })
      render(<EmptyStatePicker />)
      const menu = openCwdMenu()
      fireEvent.click(within(menu).getAllByRole('menuitem')[0]!)
      expect(useChatStore.getState().emptyCwd).toBe('/repo/a')
      expect(screen.queryByText('选择其他目录…')).toBeNull()
    })
  })

  describe('「使用 Worktree」开关', () => {
    it('emptyCwd 为空 → 完全不渲染开关，也不发探测请求', () => {
      render(<EmptyStatePicker />)
      expect(screen.queryByRole('button', { name: /Worktree/ })).toBeNull()
      expect(repoRootMock).not.toHaveBeenCalled()
    })

    it('git 仓库中 → 开关可点；按下只翻状态，不立刻建 worktree', async () => {
      useChatStore.setState({ emptyCwd: '/repo' })
      repoRootMock.mockResolvedValue({ root: '/repo', commit: 'head' } as never)
      render(<EmptyStatePicker />)
      const btn = await screen.findByRole('button', { name: '使用 Worktree', pressed: false })
      expect(btn).not.toBeDisabled()
      expect(btn.getAttribute('aria-pressed')).toBe('false')
      expect(repoRootMock).toHaveBeenCalledWith({ cwd: '/repo' })

      fireEvent.click(btn)
      expect(useChatStore.getState().emptyWorktree).toBe(true)
      // 关键契约：按下开关时不发建 worktree 请求（那是首条消息的事）。
      expect(wtCreateMock).not.toHaveBeenCalled()
      const off = screen.getByRole('button', { name: '关闭 Worktree' })
      expect(off.getAttribute('aria-pressed')).toBe('true')
    })

    it('再次按下 → 关闭状态并清掉名称', async () => {
      useChatStore.setState({ emptyCwd: '/repo', emptyWorktree: true, emptyWorktreeLabel: 'my-wt' })
      repoRootMock.mockResolvedValue({ root: '/repo', commit: 'head' } as never)
      render(<EmptyStatePicker />)
      const off = await screen.findByRole('button', { name: '关闭 Worktree' })
      // 开启时显示名称输入框（预填已有名称）
      expect(screen.getByLabelText('worktree 名称')).toHaveValue('my-wt')
      fireEvent.click(off)
      expect(useChatStore.getState().emptyWorktree).toBe(false)
      expect(useChatStore.getState().emptyWorktreeLabel).toBeUndefined()
      expect(screen.queryByLabelText('worktree 名称')).toBeNull()
    })

    it('名称输入写进 store，供发送时作为 label 带上', async () => {
      useChatStore.setState({ emptyCwd: '/repo', emptyWorktree: true })
      repoRootMock.mockResolvedValue({ root: '/repo', commit: 'head' } as never)
      render(<EmptyStatePicker />)
      fireEvent.change(await screen.findByLabelText('worktree 名称'), {
        target: { value: 'fix login' },
      })
      expect(useChatStore.getState().emptyWorktreeLabel).toBe('fix login')
    })

    it('创建在飞 → 提示改成进行中且开关/名称输入禁用（不能重复触发）', async () => {
      useChatStore.setState({ emptyCwd: '/repo', emptyWorktree: true, emptyWorktreeBusy: true })
      repoRootMock.mockResolvedValue({ root: '/repo', commit: 'head' } as never)
      render(<EmptyStatePicker />)
      expect(await screen.findByText('正在创建 worktree…')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: '关闭 Worktree' })).toBeDisabled()
      expect(screen.getByLabelText('worktree 名称')).toBeDisabled()
    })

    it('非 git 仓库 → 开关置灰且不可点，title 说明原因', async () => {
      repoRootMock.mockResolvedValue({} as never)
      await act(async () => { useChatStore.setState({ emptyCwd: '/plain-dir' }) })
      render(<EmptyStatePicker />)
      // 探测中的按钮也处于禁用态，等探测结果给出原因再检查。
      await screen.findByTitle('该目录不是 git 仓库')
      const btn = screen.getByRole('button', { name: '使用 Worktree' })
      expect(btn).toBeDisabled()
      expect(btn.getAttribute('title')).toBe('该目录不是 git 仓库')
      fireEvent.click(btn)
      expect(useChatStore.getState().emptyWorktree).toBeFalsy()
    })

    it('workspaceGitStatus 抛错 → 开关置灰且不可点', async () => {
      useChatStore.setState({ emptyCwd: '/probe-err' })
      repoRootMock.mockRejectedValue(new Error('probe down') as never)
      render(<EmptyStatePicker />)
      await screen.findByTitle(/probe down/)
      const btn = screen.getByRole('button', { name: '使用 Worktree' })
      expect(btn).toBeDisabled()
      expect(btn.getAttribute('title')).toContain('probe down')
    })

    it('目录换成非 git 仓库 → 开关自动复位（不让按钮停在做不到的状态）', async () => {
      useChatStore.setState({ emptyCwd: '/repo', emptyWorktree: true })
      repoRootMock.mockResolvedValue({ root: '/repo', commit: 'head' } as never)
      render(<EmptyStatePicker />)
      await screen.findByRole('button', { name: '关闭 Worktree' })

      repoRootMock.mockResolvedValue({} as never)
      await act(async () => { useChatStore.setState({ emptyCwd: '/plain-dir' }) })
      await waitFor(() => {
        const btn = screen.getByRole('button', { name: '使用 Worktree' })
        expect(btn).toBeDisabled()
        expect(btn).toHaveAttribute('title', '该目录不是 git 仓库')
        expect(useChatStore.getState().emptyWorktree).toBe(false)
      })
      expect(useChatStore.getState().emptyWorktreeLabel).toBeUndefined()
    })
  })
})
