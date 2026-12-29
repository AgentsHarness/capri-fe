import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import type { GitStatusData } from '../../../api/types'

// ── store / api client mock ──
const h = vi.hoisted(() => {
  const chatState: Record<string, unknown> = {}
  return {
    chatState,
    setStateSpy: vi.fn(),
    transport: {
      workspaceGitStatus: vi.fn(),
      workspaceGitDiff: vi.fn(),
      gitBranches: vi.fn(),
      gitDiffs: vi.fn(),
      gitFiles: vi.fn(),
      gitDiscard: vi.fn(),
      gitUnstage: vi.fn(),
      gitStage: vi.fn(),
      gitCommit: vi.fn(),
      gitStash: vi.fn(),
      gitCheckout: vi.fn(),
      gitLog: vi.fn(),
      gitPush: vi.fn(),
      gitPull: vi.fn(),
      gitFetch: vi.fn(),
      gitInit: vi.fn(),
      gitStashList: vi.fn(),
      gitStashPop: vi.fn(),
      gitStashDrop: vi.fn(),
      gitBranchCreate: vi.fn(),
      gitBranchDelete: vi.fn(),
      gitStageHunk: vi.fn(),
      gitRepoState: vi.fn(),
      onEvent: vi.fn(),
    },
  }
})

vi.mock('../../../store/chat/store', () => {
  const service = {
    useChatStore: Object.assign(
      (sel: (s: unknown) => unknown) => sel(h.chatState),
      { getState: () => h.chatState, setState: h.setStateSpy },
    ),
  }
  return { ...service, chatFor: () => service }
})

vi.mock('../../../api/client', () => ({
  transport: h.transport,
}))

import { GitPanel } from './GitPanel'

const { transport } = h

function setStore(patch: Record<string, unknown>) {
  Object.assign(h.chatState, patch)
}

const statusData: GitStatusData = {
  branch: 'main', commit: 'head', upstream: 'origin/main',
  ahead: 2,
  behind: 1,
  staged: [{ path: 'a.ts', type: 'edit', additions: 1, deletions: 2 }],
  unstaged: [
    { path: 'b.ts', type: 'untracked', additions: 3, deletions: 0 },
    { path: 'c.ts', type: 'edit', additions: 5, deletions: 6 },
  ],
}

beforeEach(() => {
  for (const k of Object.keys(h.chatState)) delete h.chatState[k]
  setStore({ hostId: 'device', runtimeHost: 'device', workspace: { version: 1, gitRead: true, gitWrite: true, gitSync: true }, cwd: '/work', emptyCwd: '/work', gitInfo: undefined })
  transport.workspaceGitStatus.mockReset().mockResolvedValue(statusData)
  transport.workspaceGitDiff.mockReset().mockResolvedValue({ files: [] })
  transport.gitBranches.mockReset().mockResolvedValue({
    branches: [
      { name: 'main', current: true },
      { name: 'dev', upstream: 'origin/dev' },
    ],
  })
  transport.gitDiffs.mockReset().mockResolvedValue({ files: [] })
  transport.gitFiles.mockReset().mockResolvedValue({ files: [] })
  transport.gitDiscard.mockReset().mockResolvedValue(undefined)
  transport.gitUnstage.mockReset().mockResolvedValue(undefined)
  transport.gitStage.mockReset().mockResolvedValue(undefined)
  transport.gitCommit.mockReset().mockResolvedValue(undefined)
  transport.gitStash.mockReset().mockResolvedValue(undefined)
  transport.gitCheckout.mockReset().mockResolvedValue(undefined)
  transport.gitLog.mockReset().mockResolvedValue({
    ok: true,
    commits: [
      {
        hash: '1234567890abcdef',
        shortHash: '1234567',
        author: 'Alice',
        email: 'alice@example.com',
        timestamp: 1600000000,
        date: '2020-09-13T12:26:40.000Z',
        message: 'feat: add awesome feature',
        refs: 'HEAD -> main, origin/main',
      },
    ],
  })
  transport.gitPush.mockReset().mockResolvedValue({ ok: true })
  transport.gitPull.mockReset().mockResolvedValue({ ok: true })
  transport.gitFetch.mockReset().mockResolvedValue({ ok: true })
  transport.gitInit.mockReset().mockResolvedValue({ ok: true })
  transport.gitStashList.mockReset().mockResolvedValue({
    ok: true,
    stashes: [
      {
        index: 0,
        ref: 'stash@{0}',
        hash: 'abc1234',
        date: '2026-09-05T10:15:00+08:00',
        message: 'WIP on main',
      },
    ],
  })
  transport.gitStashPop.mockReset().mockResolvedValue({ ok: true })
  transport.gitStashDrop.mockReset().mockResolvedValue({ ok: true })
  transport.gitBranchCreate.mockReset().mockResolvedValue({ ok: true })
  transport.gitBranchDelete.mockReset().mockResolvedValue({ ok: true })
  transport.gitStageHunk.mockReset().mockResolvedValue(undefined)
  transport.gitRepoState.mockReset().mockResolvedValue({
    mergeInProgress: false,
    rebaseInProgress: false,
    cherryPickInProgress: false,
    conflicts: [],
    conflictCount: 0,
  })
  transport.onEvent.mockReset().mockReturnValue(vi.fn())
})

describe('GitPanel — 打开/关闭与状态', () => {
  it('open=false → null', () => {
    const { container } = render(<GitPanel open={false} onClose={() => {}} />)
    expect(container.firstChild).toBeNull()
  })

  it('打开拉取 status + branches；渲染分支计数与行状态', async () => {
    render(<GitPanel open onClose={() => {}} />)
    expect(await screen.findByText('a.ts')).not.toBeNull()
    expect(screen.getByText('b.ts')).not.toBeNull()
    expect(screen.getByText('c.ts')).not.toBeNull()
    expect(screen.getByTitle('main')).not.toBeNull()
    expect(screen.getByLabelText('查看 2 个未推送的提交')).not.toBeNull()
    // behind 徽章（带 title 提示）文本含数量
    expect(
      screen.getByTitle('落后本地跟踪分支的提交')?.textContent,
    ).toContain('1')
    expect(screen.getByRole('tab', { name: '变更' }).textContent).toContain('3')
    expect(screen.getByText('已暂存')).not.toBeNull()
    expect(screen.getByText('已修改')).not.toBeNull()
    expect(screen.getByText('未跟踪')).not.toBeNull()
    expect(transport.workspaceGitStatus).toHaveBeenCalledWith({ cwd: '/work' })
    expect(transport.gitBranches).toHaveBeenCalledWith({ cwd: '/work' })
    expect(transport.gitFetch).not.toHaveBeenCalled()
    // HEAD 锚点 chip（含提交主题 + 复制提示）
    expect(await screen.findByTitle(/点击复制完整哈希/)).not.toBeNull()

    fireEvent.click(screen.getByRole('tab', { name: '分支与同步' }))
    expect(await screen.findByText('分支 · 2')).not.toBeNull()
    expect(screen.getByRole('button', { name: /dev/ })).not.toBeNull()
  })

  it('status 失败 → 错误视图 + 重试；非 git 仓库提示', async () => {
    // 保证错误视图稳定。
    transport.workspaceGitStatus.mockRejectedValue(new Error('git err'))
    const { container } = render(<GitPanel open onClose={() => {}} />)
    expect((await screen.findAllByText('git err')).length).toBeGreaterThanOrEqual(1)
    expect(container.textContent).toContain('host 调用失败')
    transport.workspaceGitStatus.mockResolvedValue(statusData)
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByText('a.ts')).not.toBeNull()

    transport.workspaceGitStatus.mockRejectedValue(new Error('fatal: not a git repository (or any parent up to /)'))
    const { container: c2 } = render(<GitPanel open onClose={() => {}} />)
    await screen.findByText('当前目录不是 git 仓库')
    expect(screen.queryByRole('button', { name: /初始化 Git 仓库/ })).toBeNull()
    expect(c2.textContent).toContain('当前目录不是 git 仓库')
  })

  it('gitInfo 兜底分支名（status 无 branch 时）', async () => {
    setStore({ gitInfo: { branch: 'fallback-branch' } })
    transport.workspaceGitStatus.mockResolvedValue({
      staged: [],
      unstaged: [],
    } as GitStatusData)
    const { container } = render(<GitPanel open onClose={() => {}} />)
    expect(await screen.findByText('fallback-branch')).not.toBeNull()
    expect(container.textContent).not.toContain('detached')
  })

  it('工作区无改动 → 空态', async () => {
    transport.workspaceGitStatus.mockResolvedValue({ branch: 'main', staged: [], unstaged: [] })
    render(<GitPanel open onClose={() => {}} />)
    expect(await screen.findByText('工作区没有改动')).not.toBeNull()
  })

  it('Esc / 背景点击关闭', async () => {
    const onClose = vi.fn()
    const { container } = render(<GitPanel open onClose={onClose} />)
    await screen.findByText('a.ts')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
    const dialog = container.querySelector('div[role="dialog"]')!
    fireEvent.mouseDown(dialog.firstElementChild!) // 面板内不关
    expect(onClose).toHaveBeenCalledTimes(1)
    fireEvent.mouseDown(dialog) // 背景关闭
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('sessions_changed / git_head_changed 事件触发静默刷新', async () => {
    let evHandler: ((ev: { type: string }) => void) | null = null
    transport.onEvent.mockImplementation((cb: (ev: { type: string }) => void) => {
      evHandler = cb
      return vi.fn()
    })
    render(<GitPanel open onClose={() => {}} />)
    await screen.findByText('a.ts')
    act(() => evHandler?.({ type: 'sessions_changed' }))
    await waitFor(() => expect(transport.workspaceGitStatus).toHaveBeenCalledTimes(2))
  })
})

describe('GitPanel — diff 预览', () => {
  it('选择文件 → workspaceGitDiff；patch 渲染为 diff 行', async () => {
    transport.workspaceGitDiff.mockResolvedValue({
      files: [
        {
          path: 'a.ts',
          type: 'edit',
          additions: 1,
          deletions: 1,
          patch: 'diff --git a/a.ts b/a.ts\nindex 12..34\n--- a/a.ts\n+++ b/a.ts\n@@ -1 +1 @@\n-old line\n+new line',
        },
      ],
    })
    render(<GitPanel open onClose={() => {}} />)
    fireEvent.click(await screen.findByText('a.ts'))
    expect(await screen.findByRole('button', { name: '复制文件路径' })).not.toBeNull()
    expect(screen.getByText('old line')).not.toBeNull()
    expect(screen.getByText('new line')).not.toBeNull()
    // 跳过冗余 File Header 行（diff --git / index / --- / +++），并验证 @@ 块头只出现一次
    expect(screen.queryByText(/diff --git/)).toBeNull()
    expect(screen.getAllByText(/@@ -1 \+1 @@/)).toHaveLength(1)
    expect(transport.workspaceGitDiff).toHaveBeenCalledWith({
      cwd: '/work',
      path: 'a.ts', staged: true,
    })
  })

  it('未跟踪文件直接渲染工作区补丁', async () => {
    transport.workspaceGitDiff.mockResolvedValue({
      files: [{ ...statusData.unstaged[0], patch: '@@ -0,0 +1,2 @@\n+alpha\n+beta' }],
    })
    render(<GitPanel open onClose={() => {}} />)
    fireEvent.click(await screen.findByText('b.ts'))
    expect(await screen.findByText('alpha')).not.toBeNull()
    expect(transport.workspaceGitDiff).toHaveBeenCalledWith({ cwd: '/work', path: 'b.ts', staged: false })
    expect(transport.gitFiles).not.toHaveBeenCalled()
  })

  it('无 patch → 仅统计提示', async () => {
    transport.workspaceGitDiff.mockResolvedValue({
      note: 'host 未返回 patch 内容', files: [{ path: 'a.ts', type: 'edit', additions: 1, deletions: 2 }],
    })
    render(<GitPanel open onClose={() => {}} />)
    fireEvent.click(await screen.findByText('a.ts'))
    expect(await screen.findByText(/host 未返回 patch 内容/)).not.toBeNull()
    expect(screen.getByText('（无 diff 内容）')).not.toBeNull()
  })

  it('workspaceGitDiff 失败 → diff error 行', async () => {
    transport.workspaceGitDiff.mockRejectedValue(new Error('diff boom'))
    render(<GitPanel open onClose={() => {}} />)
    fireEvent.click(await screen.findByText('a.ts'))
    expect(await screen.findByText('diff boom')).not.toBeNull()
  })

  it('再次点击取消选中 → 回到占位', async () => {
    transport.workspaceGitDiff.mockResolvedValue({
      files: [
        {
          path: 'a.ts',
          type: 'edit',
          additions: 1,
          deletions: 1,
          patch: 'diff --git a/a.ts b/a.ts\n@@ -1 +1 @@\n-x\n+y',
        },
      ],
    })
    render(<GitPanel open onClose={() => {}} />)
    const row = await screen.findByText('a.ts')
    fireEvent.click(row)
    await screen.findByText('y')
    fireEvent.click(row)
    expect(await screen.findByText('选择左侧文件查看 diff')).not.toBeNull()
  })
})

describe('GitPanel — 操作按钮', () => {
  it('stage / unstage 调用对应 RPC', async () => {
    render(<GitPanel open onClose={() => {}} />)
    await screen.findByText('a.ts')
    fireEvent.click(screen.getByRole('button', { name: 'unstage' }))
    await waitFor(() =>
      expect(transport.gitUnstage).toHaveBeenCalledWith({ cwd: '/work', paths: ['a.ts'] }),
    )
    fireEvent.click(screen.getAllByRole('button', { name: 'stage' })[0])
    await waitFor(() =>
      expect(transport.gitStage).toHaveBeenCalledWith({ cwd: '/work', paths: ['c.ts'] }),
    )
  })

  it('discard 两段确认：第二次点击确认才提交', async () => {
    render(<GitPanel open onClose={() => {}} />)
    const discard = await screen.findAllByRole('button', { name: 'discard' })
    fireEvent.click(discard[1]) // c.ts modified
    expect(screen.getByRole('button', { name: '确认？' })).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '确认？' }))
    expect(transport.gitDiscard).toHaveBeenCalledWith({ cwd: '/work', paths: ['c.ts'] })
  })

  it('discard 确认窗口超时后失效', async () => {
    render(<GitPanel open onClose={() => {}} />)
    const discard = await screen.findAllByRole('button', { name: 'discard' })
    vi.useFakeTimers()
    fireEvent.click(discard[1])
    act(() => {
      vi.advanceTimersByTime(2100)
    })
    expect(screen.queryByRole('button', { name: '确认？' })).toBeNull()
    fireEvent.click(discard[1])
    expect(transport.gitDiscard).not.toHaveBeenCalled()
    vi.useRealTimers()
  })

  it('untracked discard 带 includeUntracked', async () => {
    render(<GitPanel open onClose={() => {}} />)
    // 行排序：staged(a.ts) → modified(c.ts) → untracked(b.ts)
    const discard = await screen.findAllByRole('button', { name: 'discard' })
    fireEvent.click(discard[2]) // b.ts untracked
    fireEvent.click(screen.getByRole('button', { name: '确认？' }))
    await waitFor(() =>
      expect(transport.gitDiscard).toHaveBeenCalledWith({
        cwd: '/work',
        paths: ['b.ts'],
        includeUntracked: true,
      }),
    )
  })

  it('commit：按钮与 Enter 提交；Shift+Enter 不提交；amend 附带 amend 标记', async () => {
    render(<GitPanel open onClose={() => {}} />)
    await screen.findByText('a.ts')
    const input = screen.getByPlaceholderText(/提交信息/)
    fireEvent.change(input, { target: { value: 'fix: 修 bug' } })
    // Shift+Enter 仅换行，不触发提交
    fireEvent.keyDown(input, { key: 'Enter', shiftKey: true })
    expect(transport.gitCommit).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '提交 (1)' }))
    await waitFor(() =>
      expect(transport.gitCommit).toHaveBeenCalledWith({
        cwd: '/work',
        message: 'fix: 修 bug',
      }),
    )
    fireEvent.change(input, { target: { value: 'amend it' } })
    fireEvent.click(screen.getByRole('checkbox', { name: '修订上次' }))
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() =>
      expect(transport.gitCommit).toHaveBeenCalledWith({
        cwd: '/work',
        message: 'amend it',
        amend: true,
      }),
    )
  })

  it('stash 按钮 → gitStash', async () => {
    render(<GitPanel open onClose={() => {}} />)
    await screen.findByText('a.ts')
    fireEvent.click(screen.getByRole('button', { name: '贮藏' }))
    await waitFor(() => expect(transport.gitStash).toHaveBeenCalledWith({ cwd: '/work' }))
  })

  it('checkout 两段确认 → gitCheckout + 分支刷新', async () => {
    render(<GitPanel open onClose={() => {}} />)
    await screen.findByText('a.ts')
    fireEvent.click(screen.getByRole('tab', { name: '分支与同步' }))
    const dev = await screen.findByRole('button', { name: /dev/ })
    fireEvent.click(dev)
    fireEvent.click(dev)
    await waitFor(() =>
      expect(transport.gitCheckout).toHaveBeenCalledWith({ cwd: '/work', branch: 'dev' }),
    )
    await waitFor(() => expect(transport.gitBranches).toHaveBeenCalledTimes(2))
  })

  it('分支行「切换」按钮 → 两段确认 checkout', async () => {
    render(<GitPanel open onClose={() => {}} />)
    await screen.findByText('a.ts')
    fireEvent.click(screen.getByRole('tab', { name: '分支与同步' }))

    const switchBtn = await screen.findByRole('button', { name: '切换' })
    fireEvent.click(switchBtn)
    // 第一击 → 进入待确认态（文案变「确认」），尚未 checkout
    expect(screen.getByRole('button', { name: '确认' })).not.toBeNull()
    expect(transport.gitCheckout).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '确认' }))
    await waitFor(() =>
      expect(transport.gitCheckout).toHaveBeenCalledWith({ cwd: '/work', branch: 'dev' }),
    )
  })

  it('分支切换确认窗口保持 6 秒，超过 2 秒仍可确认，超时后自动回退', async () => {
    render(<GitPanel open onClose={() => {}} />)
    await screen.findByText('a.ts')
    fireEvent.click(screen.getByRole('tab', { name: '分支与同步' }))
    const switchBtn = await screen.findByRole('button', { name: '切换' })

    vi.useFakeTimers()
    try {
      fireEvent.click(switchBtn)
      expect(screen.getByRole('button', { name: '确认' })).not.toBeNull()

      // 3 秒（超过旧 2 秒窗口）仍保持待确认态，点击即切换
      act(() => {
        vi.advanceTimersByTime(3000)
      })
      expect(screen.getByRole('button', { name: '确认' })).not.toBeNull()

      // 超过 6 秒自动回退为「切换」，再次点击仅重新进入待确认态而不直接 checkout
      act(() => {
        vi.advanceTimersByTime(3100)
      })
      expect(screen.queryByRole('button', { name: '确认' })).toBeNull()
      fireEvent.click(screen.getByRole('button', { name: '切换' }))
      expect(transport.gitCheckout).not.toHaveBeenCalled()
      expect(screen.getByRole('button', { name: '确认' })).not.toBeNull()

      // 窗口内（3.5 秒）点击确认 → 正常提交 checkout
      act(() => {
        vi.advanceTimersByTime(3500)
      })
      fireEvent.click(screen.getByRole('button', { name: '确认' }))
      expect(transport.gitCheckout).toHaveBeenCalledWith({ cwd: '/work', branch: 'dev' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('当前分支按钮禁用；操作失败 → 可关闭的 opError 行', async () => {
    transport.gitStage.mockRejectedValue(new Error('stage boom'))
    render(<GitPanel open onClose={() => {}} />)
    await screen.findByText('a.ts')
    fireEvent.click(screen.getAllByRole('button', { name: 'stage' })[0])
    expect(await screen.findByText(/stage c\.ts 失败: stage boom/)).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '关闭错误提示' }))
    expect(screen.queryByText(/stage c\.ts 失败: stage boom/)).toBeNull()
    fireEvent.click(screen.getByRole('tab', { name: '分支与同步' }))
    expect(screen.getByRole('button', { name: /main/ })).toBeDisabled()
  })

  it('diff 顶栏直操作可直接取消暂存/暂存当前预览文件，键盘上下键切换选中文件', async () => {
    transport.workspaceGitDiff.mockResolvedValue({
      files: [{ path: 'a.ts', type: 'edit', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-a\n+b' }],
    })
    render(<GitPanel open onClose={() => {}} />)
    await screen.findByText('a.ts')

    // 键盘 ↓ 选中首个文件 a.ts
    fireEvent.keyDown(window, { key: 'ArrowDown' })
    const unstageHeaderBtn = await screen.findByRole('button', { name: '取消暂存当前文件' })
    fireEvent.click(unstageHeaderBtn)
    await waitFor(() =>
      expect(transport.gitUnstage).toHaveBeenCalledWith({ cwd: '/work', paths: ['a.ts'] }),
    )

    // 键盘 ↓ 切到下一个文件 c.ts
    fireEvent.keyDown(window, { key: 'ArrowDown' })
    const stageHeaderBtn = await screen.findByRole('button', { name: '暂存当前文件' })
    fireEvent.click(stageHeaderBtn)
    await waitFor(() =>
      expect(transport.gitStage).toHaveBeenCalledWith({ cwd: '/work', paths: ['c.ts'] }),
    )
  })
})

describe('GitPanel — 移动端多Tab与高级特性', () => {
  it('全部暂存 (Stage All) 与 全部取消 (Unstage All)', async () => {
    render(<GitPanel open onClose={() => {}} />)
    await screen.findByText('a.ts')
    fireEvent.click(screen.getByRole('button', { name: '全部暂存' }))
    await waitFor(() =>
      expect(transport.gitStage).toHaveBeenCalledWith({
        cwd: '/work',
        paths: ['c.ts', 'b.ts'],
      }),
    )

    fireEvent.click(screen.getByRole('button', { name: '全部取消' }))
    await waitFor(() =>
      expect(transport.gitUnstage).toHaveBeenCalledWith({
        cwd: '/work',
        paths: ['a.ts'],
      }),
    )
  })

  it('Hunk 块级暂存', async () => {
    setStore({ sessionId: 'opaque', workspace: { version: 1, gitRead: true, gitWrite: true } })
    transport.workspaceGitDiff.mockResolvedValue({
      files: [
        {
          path: 'c.ts',
          type: 'edit',
          additions: 1,
          deletions: 1,
          patch: 'diff --git a/c.ts b/c.ts\n@@ -1,3 +1,3 @@\n-old code\n+new awesome code',
        },
      ],
    })
    render(<GitPanel open onClose={() => {}} />)
    fireEvent.click(await screen.findByText('c.ts'))
    const stageHunkBtn = await screen.findByRole('button', { name: '暂存此块' })
    fireEvent.click(stageHunkBtn)
    await waitFor(() => {
      expect(transport.gitStageHunk).toHaveBeenCalledWith({
        cwd: '/work', sessionId: 'opaque', path: 'c.ts', hunk: '@@ -1,3 +1,3 @@', patch: expect.stringContaining('+new awesome code'),
      })
      expect(transport.gitStage).not.toHaveBeenCalled()
    })
  })

  it('切换到历史 Tab (log) → 显示 commit 列表', async () => {
    const { container } = render(<GitPanel open onClose={() => {}} />)
    await screen.findByText('a.ts')
    fireEvent.click(screen.getByRole('tab', { name: '历史' }))
    expect(await screen.findByText('选择左侧提交查看详情')).not.toBeNull()
    expect((await screen.findAllByText('feat: add awesome feature')).length).toBeGreaterThanOrEqual(1)
    expect(container.querySelector('svg circle')).not.toBeNull()
    expect(screen.getAllByText('1234567').length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('Alice')).not.toBeNull()
    expect(transport.gitLog).toHaveBeenCalledWith({ cwd: '/work', maxCount: 30 })
  })

  it('切换到分支与同步 Tab (sync) → Fetch / Pull / Push 操作', async () => {
    render(<GitPanel open onClose={() => {}} />)
    await screen.findByText('a.ts')
    fireEvent.click(screen.getByRole('tab', { name: '分支与同步' }))
    expect(await screen.findByText('远程仓库同步')).not.toBeNull()

    // Fetch
    fireEvent.click(screen.getByRole('button', { name: /Fetch/ }))
    await waitFor(() => expect(transport.gitFetch).toHaveBeenCalledWith({ cwd: '/work' }))

    // Pull
    fireEvent.click(screen.getByRole('button', { name: /Pull/ }))
    await waitFor(() => expect(transport.gitPull).toHaveBeenCalledWith({ cwd: '/work' }))

    // Push
    fireEvent.click(screen.getByRole('button', { name: /Push/ }))
    await waitFor(() => expect(transport.gitPush).toHaveBeenCalledWith({ cwd: '/work' }))
  })

  it('新建分支（含回车提交）与两步确认删除分支', async () => {
    render(<GitPanel open onClose={() => {}} />)
    await screen.findByText('a.ts')
    fireEvent.click(screen.getByRole('tab', { name: '分支与同步' }))

    const input = await screen.findByPlaceholderText('新分支名称')
    fireEvent.change(input, { target: { value: 'feature/mobile-git' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() =>
      expect(transport.gitBranchCreate).toHaveBeenCalledWith({
        cwd: '/work',
        branch: 'feature/mobile-git',
        checkout: true,
      }),
    )

    // 删除 dev 分支需两步确认：首次点击仅武装，不直接删除
    const deleteBtn = screen.getByRole('button', { name: '删除此分支' })
    fireEvent.click(deleteBtn)
    expect(transport.gitBranchDelete).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '确认删除分支' }))
    await waitFor(() =>
      expect(transport.gitBranchDelete).toHaveBeenCalledWith({
        cwd: '/work',
        branch: 'dev',
        force: true,
      }),
    )
  })

  it('Stash 列表管理：应用与两步删除', async () => {
    render(<GitPanel open onClose={() => {}} />)
    await screen.findByText('a.ts')
    fireEvent.click(screen.getByRole('tab', { name: '分支与同步' }))

    expect(await screen.findByText('WIP on main')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '应用' }))
    await waitFor(() =>
      expect(transport.gitStashPop).toHaveBeenCalledWith({
        cwd: '/work',
        index: 'stash@{0}',
      }),
    )

    // 删除两段确认
    fireEvent.click(screen.getByRole('button', { name: '删除' }))
    expect(screen.getByRole('button', { name: '确认？' })).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '确认？' }))
    await waitFor(() =>
      expect(transport.gitStashDrop).toHaveBeenCalledWith({
        cwd: '/work',
        index: 'stash@{0}',
      }),
    )
  })

  it('非 git 仓库提示与一键初始化，且隐藏其他功能', async () => {
    transport.workspaceGitStatus.mockResolvedValue({ staged: [], unstaged: [], unavailable: '当前目录不是 git 仓库', canInit: true })
    render(<GitPanel open onClose={() => {}} />)
    expect(await screen.findByText('当前目录不是 git 仓库')).not.toBeNull()
    // Tab 导航按钮不应显示
    expect(screen.queryByRole('tab', { name: '历史' })).toBeNull()
    expect(screen.queryByRole('tab', { name: '分支与同步' })).toBeNull()
    // 底部提交栏不应显示
    expect(screen.queryByPlaceholderText('提交信息（Enter 提交）')).toBeNull()
    expect(screen.queryByRole('button', { name: 'commit' })).toBeNull()

    const initBtn = screen.getByRole('button', { name: /初始化 Git 仓库/ })
    fireEvent.click(initBtn)
    await waitFor(() => expect(transport.gitInit).toHaveBeenCalledWith({ cwd: '/work' }))
  })

  it('IDEA 风格提交历史：支持按关键字过滤与查看详情', async () => {
    transport.gitLog.mockResolvedValue({
      ok: true,
      commits: [
        {
          hash: 'aaa111222333444',
          shortHash: 'aaa1112',
          author: 'Alice',
          email: 'alice@x.ai',
          timestamp: 1600000000,
          date: '2020-09-13T12:26:40.000Z',
          message: 'feat(ui): idea git log layout',
          body: '多行 body 说明第一行\n第二行',
          refs: 'HEAD -> main',
        },
        {
          hash: 'bbb222333444555',
          shortHash: 'bbb2223',
          author: 'Bob',
          email: 'bob@x.ai',
          timestamp: 1600000010,
          date: '2020-09-13T12:26:50.000Z',
          message: 'fix: duplicate hunk header',
        },
      ],
    })
    transport.gitDiffs.mockResolvedValue({
      files: [
        {
          path: 'src/ui.ts',
          type: 'edit',
          additions: 2,
          deletions: 1,
          patch: '@@ -1,3 +1,4 @@\n-old line\n+new line\n ctx line\n',
        },
      ],
    })
    render(<GitPanel open onClose={() => {}} />)
    await screen.findByText('a.ts')
    fireEvent.click(screen.getByRole('tab', { name: '历史' }))

    // 默认展示全部提交（HEAD 锚点 chip 会重复首个提交的主题）
    expect((await screen.findAllByText('feat(ui): idea git log layout')).length).toBeGreaterThanOrEqual(1)
    expect(screen.getByText('fix: duplicate hunk header')).not.toBeNull()
    expect(screen.getByText('HEAD -> main')).not.toBeNull()

    // 日期统一格式化为本地 "YYYY-MM-DD HH:mm"
    const dateTexts = screen.getAllByText(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/)
    expect(dateTexts.length).toBeGreaterThanOrEqual(2)

    // 过滤功能（只匹配列表行：限定 button.group 内的消息 span）
    const searchInput = screen.getByPlaceholderText('搜索提交信息、作者、哈希...')
    fireEvent.change(searchInput, { target: { value: 'duplicate' } })
    expect(
      screen.queryByText('feat(ui): idea git log layout', { selector: 'button.group span.truncate' }),
    ).toBeNull()
    expect(screen.getByText('fix: duplicate hunk header')).not.toBeNull()

    // 清空过滤
    fireEvent.change(searchInput, { target: { value: '' } })
    expect(screen.getAllByText('feat(ui): idea git log layout').length).toBeGreaterThanOrEqual(1)

    // 点击提交查看详情与 diff，并支持桌面关闭详情
    const selectedCommitText = screen
      .getAllByText('feat(ui): idea git log layout')
      .find((el) => el.closest('button.group'))!
    fireEvent.click(selectedCommitText)
    expect(await screen.findByRole('button', { name: '关闭提交详情' })).not.toBeNull()
    expect(selectedCommitText.closest('button')).toHaveAttribute('aria-current', 'true')
    // 完整提交信息 body 展示（RTL 默认归一化换行，用正则匹配）
    expect(screen.getByText(/多行 body 说明第一行/)).not.toBeNull()
    expect(screen.getByText(/第二行$/)).not.toBeNull()

    // 展开文件查看 patch
    fireEvent.click(screen.getByTitle('src/ui.ts'))
    expect(await screen.findByText('new line')).not.toBeNull()
    expect(screen.getByText('old line')).not.toBeNull()

    // 验证图谱节点与垂直历史连线
    const circles = document.querySelectorAll('[data-testid="git-graph-node"]')
    expect(circles.length).toBeGreaterThanOrEqual(2)
    // 第一个为 HEAD 空心圆环 (fill="none")，第二个为普通实心圆点
    expect(circles[0].getAttribute('fill')).toBe('none')
    expect(circles[0].getAttribute('stroke')).toBe('#3b82f6')
    expect(circles[1].getAttribute('fill')).toBe('#3b82f6')
    // 存在垂直连线路径
    expect(document.querySelector('svg path')).not.toBeNull()
  })

  it('历史 tab 列宽：分隔柄跟随光标（左列变宽、右邻让位）并持久化', async () => {
    localStorage.removeItem('capri-fe.gitLogColWidths')
    render(<GitPanel open onClose={() => {}} />)
    await screen.findByText('a.ts')
    fireEvent.click(screen.getByRole('tab', { name: '历史' }))

    // 默认作者列宽 110px（行单元格与表头联动）
    const authorCell = await screen.findByTitle('Alice')
    expect(authorCell.style.width).toBe('110px')
    const dateCell = screen.getByTitle('2020-09-13T12:26:40.000Z')

    // 拖「作者|日期」分隔柄 +50px → 作者变宽，日期让位
    const authorHandle = screen.getByRole('separator', { name: '调整作者列宽' })
    fireEvent.pointerDown(authorHandle, { clientX: 100, pointerId: 1 })
    fireEvent.pointerMove(authorHandle, { clientX: 150, pointerId: 1 })
    fireEvent.pointerUp(authorHandle, { pointerId: 1 })
    expect(authorCell.style.width).toBe('160px')
    expect(dateCell.style.width).toBe('70px')

    // 键盘 →：作者列继续 +8（日期只剩 6px 余量）
    fireEvent.keyDown(authorHandle, { key: 'ArrowRight' })
    expect(authorCell.style.width).toBe('166px')

    // 拖「提交信息|作者」分隔柄 +50px → 作者让位，日期不动
    const messageHandle = screen.getByRole('separator', { name: '调整提交信息列宽' })
    fireEvent.pointerDown(messageHandle, { clientX: 200, pointerId: 1 })
    fireEvent.pointerMove(messageHandle, { clientX: 250, pointerId: 1 })
    fireEvent.pointerUp(messageHandle, { pointerId: 1 })
    expect(authorCell.style.width).toBe('116px')
    expect(dateCell.style.width).toBe('64px')

    // 持久化到 localStorage
    expect(JSON.parse(localStorage.getItem('capri-fe.gitLogColWidths') ?? '{}')).toMatchObject({
      author: 116,
      date: 64,
    })
  })

  it('变更列表左侧渲染紧凑图标按钮与状态徽章', async () => {
    render(<GitPanel open onClose={() => {}} />)
    await screen.findByText('a.ts')
    // 状态徽章：字母按 changeType（M/U…），色调按 staged/unstaged
    expect(screen.getByTitle('已暂存 · 修改')).not.toBeNull()
    expect(screen.getByTitle('未暂存 · 修改')).not.toBeNull()
    expect(screen.getByTitle('未跟踪 (untracked)')).not.toBeNull()

    // 删除文件 → D 徽章（而非 M）
    transport.workspaceGitStatus.mockResolvedValue({
      branch: 'main',
      staged: [{ path: 'gone.ts', type: 'delete', additions: 0, deletions: 9 }],
      unstaged: [],
    })
    const p2 = render(<GitPanel open onClose={() => {}} />)
    expect(await p2.findByText('gone.ts')).not.toBeNull()
    expect(p2.getByTitle('已暂存 · 删除')).not.toBeNull()
    const dBadge = p2.container.querySelector('span[title="已暂存 · 删除"]')
    expect(dBadge?.textContent).toBe('D')
  })

  it('↑N 徽章点开未推送提交列表（range 查询 @{upstream}..HEAD）', async () => {
    setStore({ workspace: { version: 1, gitRead: true } })
    render(<GitPanel open onClose={() => {}} />)
    await screen.findByText('a.ts')
    fireEvent.click(screen.getByRole('button', { name: /查看 2 个未推送的提交/ }))
    await waitFor(() =>
      expect(transport.gitLog).toHaveBeenCalledWith({
        cwd: '/work',
        range: '@{upstream}..HEAD',
        maxCount: 50,
      }),
    )
    expect((await screen.findAllByText('feat: add awesome feature')).length).toBeGreaterThanOrEqual(1)
  })

  it('merge 进行中 + 冲突 → 状态横幅展示冲突文件（最多 3 个）', async () => {
    transport.gitRepoState.mockResolvedValue({
      mergeInProgress: true,
      rebaseInProgress: false,
      cherryPickInProgress: false,
      conflicts: ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts'],
      conflictCount: 4,
    })
    render(<GitPanel open onClose={() => {}} />)
    expect(await screen.findByText('merge 进行中')).not.toBeNull()
    expect(screen.getByText(/4 个冲突文件待解决/)).not.toBeNull()
    expect(screen.getByTitle('src/a.ts')).not.toBeNull()
    expect(screen.getByTitle('src/c.ts')).not.toBeNull()
    expect(screen.queryByTitle('src/d.ts')).toBeNull()
    expect(screen.getByText('… 共 4 个文件')).not.toBeNull()
  })

  it('点击顶栏分支名跳转到分支与同步 Tab', async () => {
    render(<GitPanel open onClose={() => {}} />)
    await screen.findByText('a.ts')
    fireEvent.click(screen.getByRole('button', { name: '查看分支与同步' }))
    expect(await screen.findByText('远程仓库同步')).not.toBeNull()
    expect(screen.getByText('分支 · 2')).not.toBeNull()
  })

  it('变更筛选只显示对应文件，并在切换筛选时收起 diff', async () => {
    render(<GitPanel open onClose={() => {}} />)
    await screen.findByText('a.ts')

    fireEvent.click(screen.getByRole('button', { name: /暂存文件 1/ }))
    expect(screen.getByText('a.ts')).not.toBeNull()
    expect(screen.queryByText('b.ts')).toBeNull()
    expect(screen.queryByText('c.ts')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /待暂存文件 2/ }))
    expect(screen.queryByText('a.ts')).toBeNull()
    expect(screen.getByText('b.ts')).not.toBeNull()
    expect(screen.getByText('c.ts')).not.toBeNull()
  })

  it('分支筛选支持按名称和远程分支搜索', async () => {
    render(<GitPanel open onClose={() => {}} />)
    await screen.findByText('a.ts')
    fireEvent.click(screen.getByRole('tab', { name: '分支与同步' }))

    const input = await screen.findByPlaceholderText('筛选分支')
    fireEvent.change(input, { target: { value: 'origin/dev' } })
    expect(screen.getByRole('button', { name: /dev/ })).not.toBeNull()
    expect(screen.queryByRole('button', { name: /main/ })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '清除分支筛选' }))
    expect(screen.getByRole('button', { name: /main/ })).toBeDisabled()
  })
})

describe('GitPanel — Host 工作区', () => {
  beforeEach(() => {
    setStore({ sessionId: 'opaque', sessions: [{ sessionId: 'opaque', runtimeId: 'example' }],
      workspace: { version: 1, gitRead: true, gitWrite: false, gitSync: false } })
  })

  it('只读仍能翻页并查看分支和 stash，打开和刷新不访问远端', async () => {
    const commit = { hash: 'abcdef', shortHash: 'abc', author: 'A', message: 'base', parents: [], timestamp: 10 }
    transport.gitLog.mockImplementation(async ({ skip }) => skip
      ? { commits: [{ ...commit, hash: 'older', message: 'older commit' }] }
      : { commits: [commit], hasMore: true })
    render(<GitPanel open onClose={() => {}} />)
    await screen.findByText('a.ts')
    expect(screen.queryAllByRole('button', { name: /^(stage|unstage|discard|提交|贮藏)/ })).toHaveLength(0)
    fireEvent.click(screen.getByRole('tab', { name: '历史' }))
    fireEvent.click(await screen.findByRole('button', { name: '加载更多' }))
    expect(await screen.findByText('older commit')).toBeInTheDocument()
    expect(transport.gitLog).toHaveBeenCalledWith({ sessionId: 'opaque', cwd: '/work', maxCount: 30, skip: 1 })
    fireEvent.click(screen.getByRole('tab', { name: '分支与同步' }))
    expect(await screen.findByText('WIP on main')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /dev/ })).toBeDisabled()
    expect(screen.queryAllByRole('button', { name: /Fetch|Pull|Push|应用|删除|贮藏当前改动/ })).toHaveLength(0)
    expect(transport.gitFetch).not.toHaveBeenCalled()
  })

  it('重连到同一个目录和会话时丢弃旧状态', async () => {
    let resolve!: (data: GitStatusData) => void
    transport.workspaceGitStatus.mockImplementationOnce(() => new Promise((done) => { resolve = done }))
    const view = render(<GitPanel open onClose={() => {}} />)
    setStore({ workspaceEpoch: 2 })
    view.rerender(<GitPanel open onClose={() => {}} />)
    await screen.findByText('a.ts')
    await act(async () => resolve({ staged: [], unstaged: [] }))
    expect(screen.getByText('a.ts')).toBeInTheDocument()
  })

  it('HEAD 和路径相同时显式刷新仍更新选中补丁', async () => {
    transport.workspaceGitStatus.mockResolvedValue({ ...statusData, commit: 'same' })
    const file = statusData.unstaged[1]
    transport.workspaceGitDiff.mockResolvedValueOnce({ files: [{ ...file, patch: '+old text' }] })
      .mockResolvedValueOnce({ files: [{ ...file, patch: '+new text' }] })
    render(<GitPanel open onClose={() => {}} />)
    fireEvent.click(await screen.findByText('c.ts'))
    await screen.findByText(/old text/)
    fireEvent.click(screen.getByTitle('重新拉取 git 状态'))
    expect(await screen.findByText(/new text/)).toBeInTheDocument()
    expect(screen.queryByText(/old text/)).toBeNull()
    expect(transport.gitFetch).not.toHaveBeenCalled()
  })

  it('初始提交前禁用 amend 和 stash，提交后无上游时仍可显式推送', async () => {
    setStore({ workspace: { version: 1, gitRead: true, gitWrite: true, gitSync: true } })
    const repo = { ...statusData, commit: undefined, upstream: undefined, root: '/work', ahead: 0, behind: 0, hasOrigin: true }
    transport.workspaceGitStatus.mockResolvedValueOnce(repo).mockResolvedValue({ ...repo, commit: 'first' })
    render(<GitPanel open onClose={() => {}} />)
    await screen.findByText('a.ts')
    expect(screen.getByRole('checkbox', { name: '修订上次' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '贮藏' })).toBeDisabled()
    fireEvent.click(screen.getByTitle('重新拉取 git 状态'))
    await waitFor(() => expect(screen.getByRole('checkbox', { name: '修订上次' })).toBeEnabled())
    fireEvent.click(screen.getByRole('tab', { name: '分支与同步' }))
    expect(screen.getByRole('button', { name: /Pull/ })).toBeDisabled()
    expect(screen.getByRole('button', { name: /Push/ })).toBeEnabled()
    expect(transport.gitFetch).not.toHaveBeenCalled()
  })
})

describe('GitPanel — Pi 只读变更', () => {
  const sessionId = 'pi_' + 'a'.repeat(32)
  beforeEach(() => {
    setStore({ sessionId, workspace: { version: 1, gitRead: true } })
  })

  it('同一路径的两组变更分别预览，刷新不访问远端', async () => {
    const file = statusData.staged[0]
    transport.workspaceGitStatus.mockResolvedValue({ ...statusData, unstaged: [file] })
    transport.workspaceGitDiff.mockImplementation(async ({ staged }) => ({
      files: [{ ...file, patch: `@@ -1 +1 @@\n-before\n+${staged ? 'index' : 'working'}` }],
    }))
    render(<GitPanel open onClose={() => {}} />)
    const [index, working] = await screen.findAllByText('a.ts')
    expect(transport.workspaceGitStatus).toHaveBeenCalledWith({ cwd: '/work', sessionId })
    fireEvent.click(index)
    expect(await screen.findByText('index')).toBeInTheDocument()
    fireEvent.click(working)
    expect(await screen.findByText('working')).toBeInTheDocument()
    expect(screen.queryByText('index')).toBeNull()
    expect(transport.workspaceGitDiff).toHaveBeenLastCalledWith({ cwd: '/work', sessionId, path: 'a.ts', staged: false })
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryAllByRole('button', { name: /^(stage|unstage|discard|暂存此块|全部暂存|全部取消)$/ })).toHaveLength(0)
    fireEvent.click(screen.getByTitle('重新拉取 git 状态'))
    await waitFor(() => expect(transport.workspaceGitStatus).toHaveBeenCalledTimes(2))
    for (const fn of [transport.gitFetch, transport.gitDiffs]) {
      expect(fn).not.toHaveBeenCalled()
    }
  })

  it('未跟踪二进制仅显示本地返回的说明，切换工作区丢弃旧预览', async () => {
    transport.workspaceGitDiff.mockResolvedValue({ files: [statusData.unstaged[0]], note: 'binary file' })
    const panel = render(<GitPanel open onClose={() => {}} />)
    fireEvent.click(await screen.findByText('b.ts'))
    expect(await screen.findByText('binary file')).toBeInTheDocument()
    expect(transport.gitFiles).not.toHaveBeenCalled()
    setStore({ cwd: '/another' })
    transport.workspaceGitStatus.mockResolvedValue({ staged: [], unstaged: [] })
    panel.rerender(<GitPanel open onClose={() => {}} />)
    expect(await screen.findByText('工作区没有改动')).toBeInTheDocument()
    expect(screen.queryByText('binary file')).toBeNull()
    expect(transport.workspaceGitDiff).toHaveBeenCalledTimes(1)
  })

  it('空态不回落到过期 cwd，选择目录后能重试，不允许 git init', async () => {
    setStore({ sessionId: undefined, emptyCwd: undefined, runtimeChoice: 'pi' })
    const panel = render(<GitPanel open onClose={() => {}} />)
    expect(transport.workspaceGitStatus).not.toHaveBeenCalled()
    setStore({ emptyCwd: '/selected' })
    transport.workspaceGitStatus.mockResolvedValueOnce({ staged: [], unstaged: [], unavailable: 'no git' })
    panel.rerender(<GitPanel open onClose={() => {}} />)
    expect(await screen.findByText('no git')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /git init/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByText('b.ts')).toBeInTheDocument()
    expect(transport.workspaceGitStatus).toHaveBeenLastCalledWith({ cwd: '/selected' })
    expect(transport.gitInit).not.toHaveBeenCalled()
  })

  it('没有 gitRead 能力时不打开面板', () => {
    setStore({ workspace: { version: 1, gitRead: false } })
    render(<GitPanel open onClose={() => {}} />)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(transport.workspaceGitStatus).not.toHaveBeenCalled()
    expect(transport.gitFetch).not.toHaveBeenCalled()
  })
})
