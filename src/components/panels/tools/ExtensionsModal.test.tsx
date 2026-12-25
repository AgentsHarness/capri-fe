import { connectedRuntime } from '../../../test/runtime'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, act, waitFor } from '@testing-library/react'
import { useChatStore } from '../../../store/chat'
import { useUiStore } from '../../../store/ui'

// transport 直连 host：单测里全部换成可控 mock。
const { transportMock, featureOverride } = vi.hoisted(() => ({
  transportMock: {
    extensions: vi.fn(),
    hooksList: vi.fn(),
    hooksAction: vi.fn(),
    skillsList: vi.fn(),
    skillsToggle: vi.fn(),
    workflowsList: vi.fn(),
    // historyPins 等模块加载期注册 onEvent 回调
    onEvent: vi.fn(() => () => {}),
  },
  featureOverride: { current: undefined as ((id?: string) => unknown) | undefined },
}))
vi.mock('../../../api/client', () => ({ transport: { ...transportMock, providers: { grok: transportMock } } }))
vi.mock('../../../store/chat/runtimeFeatures', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../store/chat/runtimeFeatures')>()
  return {
    ...actual,
    runtimeFeatures: (id?: string, owner?: Parameters<typeof actual.runtimeFeatures>[1]) =>
      (featureOverride.current?.(id) as ReturnType<typeof actual.runtimeFeatures>) ?? actual.runtimeFeatures(id, owner),
  }
})

import { ExtensionsModal } from './ExtensionsModal'

/** Agent 实时注册表（x.ai/hooks/list 形，源 = TUI /hooks 面板）。 */
const liveHooks = {
  hooks: [
    {
      name: 'global/spawn-log:PostToolUse[0].hooks[0]',
      event: 'post_tool_use',
      handlerType: 'command',
      matcher: 'spawn_subagent|send_subagent_message',
      command: '$HOME/.grok/bin/spawn-subagent-log.py',
      timeoutMs: 5000,
      sourceDir: '/Users/x/.grok/hooks',
    },
    {
      name: 'global/spawn-log:PreToolUse[0].hooks[0]',
      event: 'pre_tool_use',
      matcher: 'spawn_subagent|send_subagent_message',
      command: '$HOME/.grok/bin/spawn-subagent-log.py',
      sourceDir: '/Users/x/.grok/hooks',
      disabled: false,
    },
    {
      name: 'project/guard:Stop[0].hooks[0]',
      event: 'stop',
      command: 'bin/verify.sh',
      sourceDir: '/repo/.grok/hooks',
      disabled: true,
    },
  ],
  projectTrusted: true,
  loadErrors: [],
}

/** 插件目录与实时注册表独立读取。 */
const payload = {
  hooks: [
    { name: 'b-hook', command: 'cmd b', enabled: true },
    { name: 'a-hook', event: 'pre_tool_use' },
  ],
  plugins: [{ name: 'plug', source: 'github.com/x', enabled: false }],
  skills: [
    { name: 'local-s', scope: 'project', path: '/x/SKILL.md', enabled: true },
    { name: 'local-s2', scope: 'user' },
  ],
}

function setup(overrides: Record<string, unknown> = {}) {
  useChatStore.setState({
    hooksVersion: 0, catalogs: undefined, conn: 'ready', sessionId: 'sess-1',
    ...connectedRuntime('grok', { 'grok.hooks': true, 'grok.hooks.manage': true, 'grok.plugins': true,
      'grok.workflows': true, 'grok.workflows.manage': true, 'grok.skills': true, 'grok.skills.manage': true }),
    cwd: '/repo',
    statusText: '',
    ...overrides,
  })
  useUiStore.setState({ overlay: { kind: 'extensions', tab: 'hooks' } })
}

function clickText(text: string) {
  fireEvent.click(screen.getByText(text).closest('button') as HTMLElement)
}

describe('ExtensionsModal', () => {
  beforeEach(() => {
    featureOverride.current = undefined
    transportMock.extensions.mockReset().mockResolvedValue(payload)
    transportMock.hooksList.mockReset().mockResolvedValue(liveHooks)
    transportMock.hooksAction.mockReset().mockResolvedValue({})
    transportMock.skillsList.mockReset().mockResolvedValue(payload.skills)
    transportMock.skillsToggle.mockReset().mockResolvedValue({})
    transportMock.workflowsList.mockReset().mockResolvedValue({
      workflows: [
        { name: 'b-wf', description: 'touches ci', source: 'user', path: '/x/.grok/workflows/b-wf.rhai' },
        { name: 'a-wf', description: 'docs', source: 'user', when_to_use: '调研时' },
      ],
    })
    setup()
  })

  it('未打开 → null', () => {
    useUiStore.setState({ overlay: null })
    const { container } = render(<ExtensionsModal />)
    expect(container.firstChild).toBeNull()
  })

  it('打开即拉取：hooks 走 agent 实时注册表（TUI 同源），按来源分组', async () => {
    render(<ExtensionsModal />)
    expect(await screen.findByText('on:pre_tool_use /spawn_subagent|send_subagent_message')).not.toBeNull()
    expect(transportMock.hooksList).toHaveBeenCalledWith({ sessionId: 'sess-1' })
    expect(transportMock.extensions).not.toHaveBeenCalled()
    expect(transportMock.skillsList).not.toHaveBeenCalled()
    expect(transportMock.workflowsList).not.toHaveBeenCalled()
    // 行描述：→ command（TUI hook_row_desc）——pre/post 两条同命令
    expect(screen.getAllByText('→ $HOME/.grok/bin/spawn-subagent-log.py').length).toBeGreaterThanOrEqual(2)
    // 来源分组：Global 在 Project 前（kind 1 < 0 ？不：Project=0 在前）
    expect(screen.getByText('Global hooks')).not.toBeNull()
    expect(screen.getByText('Project hooks')).not.toBeNull()
    const dialog = screen.getByRole('dialog', { name: 'extensions' })
    expect(dialog.textContent!.indexOf('Project hooks')).toBeLessThan(
      dialog.textContent!.indexOf('Global hooks'),
    )
    // 组内 A-Z：post 在 pre 前
    expect(dialog.textContent!.indexOf('on:post_tool_use')).toBeLessThan(
      dialog.textContent!.indexOf('on:pre_tool_use'),
    )
  })

  it('hooks 列表：禁用条目显示 [disabled] 徽标', async () => {
    render(<ExtensionsModal />)
    await screen.findByText('on:pre_tool_use /spawn_subagent|send_subagent_message')
    expect(screen.getByText('[disabled]')).not.toBeNull()
  })

  it('hooks「重载 hooks（热加载）」→ x.ai/hooks/action reload + 重新拉取', async () => {
    render(<ExtensionsModal />)
    await screen.findByText('on:pre_tool_use /spawn_subagent|send_subagent_message')
    fireEvent.click(screen.getByText('重载 hooks（热加载）'))
    expect(transportMock.hooksAction).toHaveBeenCalledWith({ sessionId: 'sess-1', action: { type: 'reload' } })
    await act(async () => {})
    expect(transportMock.hooksList).toHaveBeenCalledTimes(2)
  })

  it('重载按钮与状态过滤条（All/Enabled/Disabled）同行', async () => {
    render(<ExtensionsModal />)
    await screen.findByText('重载 hooks（热加载）')
    const allBtn = screen.getByRole('button', { name: 'All' })
    const reloadBtn = screen.getByRole('button', { name: '重载 hooks（热加载）' })
    // 同一过滤条容器（All 左，重载 ml-auto 右对齐）
    expect(reloadBtn.closest('div')).toBe(allBtn.closest('div'))
  })

  it('hooks 启停 → x.ai/hooks/action enable/disable + 重新拉取', async () => {
    render(<ExtensionsModal />)
    await screen.findByText('on:pre_tool_use /spawn_subagent|send_subagent_message')
    // 组内 A-Z 第一行是 post（on:post 在 on:pre 前）→ 停用
    const offBtn = screen.getAllByRole('button', { name: '停用' })[0]
    fireEvent.click(offBtn)
    expect(transportMock.hooksAction).toHaveBeenCalledWith({
      sessionId: 'sess-1', action: { type: 'disable', hook_name: 'global/spawn-log:PostToolUse[0].hooks[0]' },
    })
    await act(async () => {})
    expect(transportMock.hooksList).toHaveBeenCalledTimes(2)
    // guard（disabled）→ 启用
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '启用' })) })
    expect(transportMock.hooksAction).toHaveBeenLastCalledWith({
      sessionId: 'sess-1', action: { type: 'enable', hook_name: 'project/guard:Stop[0].hooks[0]' },
    })
  })

  it('hooks 启停失败 → 行内错误', async () => {
    transportMock.hooksAction.mockRejectedValue(new Error('managed policy refuses'))
    render(<ExtensionsModal />)
    await screen.findByText('on:pre_tool_use /spawn_subagent|send_subagent_message')
    fireEvent.click(screen.getAllByRole('button', { name: '停用' })[0])
    expect(
      await screen.findByText(/停用失败（global\/spawn-log:PostToolUse\[0\]\.hooks\[0\]）: managed policy refuses/),
    ).not.toBeNull()
  })

  it('状态过滤：Enabled / Disabled（status 未知的条目始终可见）', async () => {
    render(<ExtensionsModal />)
    await screen.findByText('on:pre_tool_use /spawn_subagent|send_subagent_message')
    clickText('Disabled')
    // pre 明确 enabled → 被过滤；post（状态未知）恒可见；guard disabled 显示
    expect(screen.queryByText('on:pre_tool_use /spawn_subagent|send_subagent_message')).toBeNull()
    expect(screen.getByText('on:post_tool_use /spawn_subagent|send_subagent_message')).not.toBeNull()
    expect(screen.getByText('on:stop')).not.toBeNull()
    clickText('All')
    expect(screen.getByText('on:pre_tool_use /spawn_subagent|send_subagent_message')).not.toBeNull()
  })

  it('hooks 查询失败可重试，插件清单保持独立', async () => {
    transportMock.hooksList.mockRejectedValueOnce(new Error('net down'))
    render(<ExtensionsModal />)
    expect((await screen.findByRole('dialog', { name: 'extensions' })).textContent).toContain(
      'net down',
    )
    expect(transportMock.extensions).not.toHaveBeenCalled()
    clickText('重试')
    expect(await screen.findByText('on:pre_tool_use /spawn_subagent|send_subagent_message')).not.toBeNull()
  })

  it('plugins tab：按 source 分组展示已安装插件', async () => {
    render(<ExtensionsModal />)
    clickText('plugins')
    expect(await screen.findByText('plug')).not.toBeNull()
    // source 出现在组头 + 插件行
    expect(screen.getAllByText('github.com/x').length).toBeGreaterThan(0)
    // 无 managePlugins 权限时不渲染启停按钮
    expect(screen.queryByRole('button', { name: '启用' })).toBeNull()
    expect(screen.queryByRole('button', { name: '停用' })).toBeNull()
  })

  it('plugins tab：授予 managePlugins 时支持启停并刷新目录', async () => {
    const pluginsLoad = vi.fn().mockResolvedValue({
      plugins: [
        { name: 'kit-off', source: 'project', enabled: false, version: '1.0.0' },
        { name: 'kit-on', source: 'global', enabled: true },
        { name: 'kit-unknown', source: 'builtin' },
      ],
      hooks: [],
      skills: [],
    })
    const pluginsToggle = vi.fn().mockResolvedValue({ ok: true })
    const agyMockFeatures = {
      plugins: { key: 'catalog.plugins', load: (sessionId: string, cwd?: string) => pluginsLoad(sessionId, cwd) },
      managePlugins: { key: 'catalog.plugins', manage: true, toggle: (params: unknown) => pluginsToggle(params) },
    }
    featureOverride.current = (id?: string) => (id === 'agy' ? agyMockFeatures : undefined)
    useChatStore.setState({
      hooksVersion: 0, catalogs: undefined, conn: 'ready', sessionId: 'sess-1',
      ...connectedRuntime('agy', { 'catalog.plugins': true, 'catalog.plugins.manage': true }),
      cwd: '/repo',
      statusText: '',
    })
    useUiStore.setState({ overlay: { kind: 'extensions', tab: 'plugins' } })

    render(<ExtensionsModal />)
    expect(await screen.findByText('kit-off')).not.toBeNull()
    expect(screen.getByRole('button', { name: '启用' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '停用' })).toBeEnabled()
    // enabled 未知的条目不渲染启停按钮
    expect(screen.getAllByRole('button', { name: /启用|停用/ })).toHaveLength(2)

    pluginsLoad.mockResolvedValueOnce({
      plugins: [
        { name: 'kit-off', source: 'project', enabled: true, version: '1.0.0' },
        { name: 'kit-on', source: 'global', enabled: true },
        { name: 'kit-unknown', source: 'builtin' },
      ],
      hooks: [],
      skills: [],
    })
    fireEvent.click(screen.getByRole('button', { name: '启用' }))
    expect(pluginsToggle).toHaveBeenCalledWith({
      sessionId: 'sess-1',
      cwd: '/repo',
      name: 'kit-off',
      enabled: true,
    })
    await act(async () => {})
    expect(pluginsLoad).toHaveBeenCalledTimes(2)
    expect(useChatStore.getState().statusText).toBe('已启用插件 kit-off')
    expect(screen.getAllByRole('button', { name: '停用' })).toHaveLength(2)

    pluginsToggle.mockRejectedValueOnce(new Error('cli failed'))
    pluginsLoad.mockResolvedValueOnce({
      plugins: [
        { name: 'kit-off', source: 'project', enabled: true, version: '1.0.0' },
        { name: 'kit-on', source: 'global', enabled: true },
        { name: 'kit-unknown', source: 'builtin' },
      ],
      hooks: [],
      skills: [],
    })
    fireEvent.click(screen.getAllByRole('button', { name: '停用' })[0])
    expect(await screen.findByText('kit-on: cli failed')).toBeInTheDocument()
  })

  it('skills tab：启停后刷新对应会话的 agent 注册表', async () => {
    transportMock.skillsList.mockResolvedValue([
      { name: 'local-s', scope: 'user', enabled: false },
      { name: 'agent-s', scope: 'bundled' },
    ])
    render(<ExtensionsModal />)
    clickText('skills')
    // agent 侧覆盖后 local-s 变为禁用态 → 「启用」按钮
    const enable = await screen.findByRole('button', { name: '启用' })
    transportMock.skillsList.mockResolvedValue([{ name: 'local-s', scope: 'user', enabled: true }])
    fireEvent.click(enable)
    expect(transportMock.skillsToggle).toHaveBeenCalledWith({
      sessionId: 'sess-1', name: 'local-s',
      enabled: true,
      cwd: '/repo',
    })
    await act(async () => {})
    expect(useChatStore.getState().statusText).toBe('已启用 skill local-s')
    // 成功翻转后按钮变「禁用」（local-s 与 agent-s 各一）
    expect(screen.getAllByRole('button', { name: '禁用' }).length).toBeGreaterThan(0)
  })

  it('skill 启停失败 → 行内错误', async () => {
    transportMock.skillsList.mockResolvedValue([{ name: 'agent-only', scope: 'bundled' }])
    transportMock.skillsToggle.mockRejectedValue(new Error('nope'))
    render(<ExtensionsModal />)
    clickText('skills')
    fireEvent.click(await screen.findByRole('button', { name: '禁用' }))
    expect(await screen.findByText('agent-only: nope')).not.toBeNull()
  })

  it('技能开关响应丢失时回读同名项，确认后复用新状态', async () => {
    const rows = ['one', 'two'].map((id) => ({ name: 'check', qualifiedName: `${id}:check`, scope: 'plugin', enabled: true }))
    transportMock.skillsList.mockResolvedValueOnce(rows).mockResolvedValue(rows.map((row) => ({ ...row, enabled: false })))
    transportMock.skillsToggle.mockRejectedValueOnce(new TypeError('connection lost'))
    render(<ExtensionsModal />)
    clickText('skills')
    expect(await screen.findByText('two:check')).toBeInTheDocument()
    fireEvent.click(screen.getAllByRole('button', { name: '禁用' })[0])
    expect(await screen.findAllByRole('button', { name: '启用' })).toHaveLength(2)
    expect(transportMock.skillsToggle).toHaveBeenCalledTimes(1)
    expect(transportMock.skillsToggle).toHaveBeenCalledWith({ sessionId: 'sess-1', name: 'check', enabled: false, cwd: '/repo' })
    expect(transportMock.skillsList).toHaveBeenCalledTimes(2)
    expect(screen.queryByText(/connection lost/)).toBeNull()
    expect(useChatStore.getState().statusText).toBe('已禁用 skill check')
  })

  it('hooks 写入超时后按名称核对目标状态，期间的版本推送合并成一次读取', async () => {
    const row = liveHooks.hooks[0]
    transportMock.hooksList.mockResolvedValueOnce({ hooks: [row] }).mockResolvedValue({ hooks: [{ ...row, disabled: true }] })
    transportMock.hooksAction.mockImplementationOnce(async () => {
      useChatStore.setState({ hooksVersion: 1 })
      throw new TypeError('timeout')
    })
    render(<ExtensionsModal />)
    fireEvent.click(await screen.findByRole('button', { name: '停用' }))
    expect(await screen.findByRole('button', { name: '启用' })).toBeEnabled()
    expect(screen.queryByText(/timeout/)).toBeNull()
    expect(transportMock.hooksAction).toHaveBeenCalledTimes(1)
    expect(transportMock.hooksList).toHaveBeenCalledTimes(2)
  })

  it('切换工作目录后丢弃迟到的技能写入结果', async () => {
    let resolve!: () => void
    transportMock.skillsToggle.mockReturnValueOnce(new Promise<void>((done) => { resolve = done }))
    render(<ExtensionsModal />)
    clickText('skills')
    fireEvent.click((await screen.findAllByRole('button', { name: '禁用' }))[0])
    transportMock.skillsList.mockResolvedValue([{ name: 'next', enabled: true }])
    act(() => useChatStore.setState({ cwd: '/next' }))
    expect(useUiStore.getState().overlay).toBeNull()
    act(() => useUiStore.setState({ overlay: { kind: 'extensions', tab: 'skills' } }))
    await screen.findByText('next')
    await act(async () => { resolve() })
    expect(useChatStore.getState().statusText).toBe('')
    expect(screen.queryByText('local-s')).toBeNull()
    expect(transportMock.skillsList).toHaveBeenCalledTimes(2)
  })

  it('技能列表查询失败展示错误，保留独立插件清单', async () => {
    transportMock.skillsList.mockRejectedValue(new Error('agent 挂了'))
    render(<ExtensionsModal />)
    clickText('skills')
    expect(await screen.findByText(/agent 挂了/)).toBeInTheDocument()
    expect(transportMock.extensions).not.toHaveBeenCalled()
    expect(screen.queryByText('local-s')).toBeNull()
  })

  it('skills 分组可折叠（Project / User 顺序）', async () => {
    render(<ExtensionsModal />)
    clickText('skills')
    expect(await screen.findByText('Project')).not.toBeNull()
    expect(screen.getByText('User')).not.toBeNull()
    // Project 在 User 前（TUI scope 顺序）
    const dialog = screen.getByRole('dialog', { name: 'extensions' })
    expect(dialog.textContent!.indexOf('Project')).toBeLessThan(
      dialog.textContent!.indexOf('User'),
    )
    clickText('Project')
    expect(screen.queryByText('local-s')).toBeNull()
    clickText('Project')
    expect(screen.getByText('local-s')).not.toBeNull()
  })

  it('workflows tab：目录浏览（A–Z 平铺，name/描述/source/when to use/path）', async () => {
    setup({ sessionId: 'sess-1' })
    render(<ExtensionsModal />)
    clickText('workflows')
    expect(await screen.findByText('a-wf')).not.toBeNull()
    expect(transportMock.workflowsList).toHaveBeenCalledWith({ sessionId: 'sess-1' })
    expect(screen.getByText('touches ci')).not.toBeNull()
    // 无状态过滤条（TUI Workflows tab 恒 StatusFilter::All）
    expect(screen.queryByText('Enabled')).toBeNull()
    // A–Z：a-wf 在 b-wf 前面
    const dialog = screen.getByRole('dialog', { name: 'extensions' })
    expect(dialog.textContent!.indexOf('a-wf')).toBeLessThan(
      dialog.textContent!.indexOf('b-wf'),
    )
    expect(screen.getByText('when to use · 调研时')).not.toBeNull()
    expect(screen.getByText('/x/.grok/workflows/b-wf.rhai')).not.toBeNull()
  })

  it('workflows tab：加载态', async () => {
    transportMock.workflowsList.mockReturnValue(new Promise(() => {}))
    render(<ExtensionsModal />)
    clickText('workflows')
    expect(await screen.findByText('加载 workflows…')).not.toBeNull()
  })

  it('workflows tab：空态（gate 关闭 / 无已安装 workflow 同样为空）', async () => {
    transportMock.workflowsList.mockResolvedValue({ workflows: [] })
    render(<ExtensionsModal />)
    clickText('workflows')
    expect(await screen.findByText(/暂无已安装的 workflows/)).not.toBeNull()
  })

  it('workflows tab：请求失败 → 错误 + 重试', async () => {
    transportMock.workflowsList.mockRejectedValueOnce(new Error('wf net down'))
    render(<ExtensionsModal />)
    clickText('workflows')
    expect(await screen.findByText('wf net down')).not.toBeNull()
    clickText('重试')
    expect(await screen.findByText('a-wf')).not.toBeNull()
  })

  it('hooksVersion 变化 → 重新拉取', async () => {
    render(<ExtensionsModal />)
    await screen.findByText('on:pre_tool_use /spawn_subagent|send_subagent_message')
    expect(transportMock.hooksList).toHaveBeenCalledTimes(1)
    await act(async () => { useChatStore.setState({ hooksVersion: 1 }) })
    expect(transportMock.hooksList).toHaveBeenCalledTimes(2)
  })

  it('Esc / 背景点击关闭', async () => {
    const first = render(<ExtensionsModal />)
    await screen.findByText('on:pre_tool_use /spawn_subagent|send_subagent_message')
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(useUiStore.getState().overlay).toBeNull()
    first.unmount()
    setup()
    render(<ExtensionsModal />)
    await screen.findByText('on:pre_tool_use /spawn_subagent|send_subagent_message')
    const overlay = screen.getByRole('dialog', { name: 'extensions' })
    fireEvent.mouseDown(overlay)
    expect(useUiStore.getState().overlay).toBeNull()
  })

  it('plugins tab：不可启停插件隐藏开关，支持检查更新与更新', async () => {
    const pluginsLoad = vi.fn().mockResolvedValue({
      plugins: [
        { name: 'pkg-a', source: 'package', enabled: true, canToggle: false, version: '1.0.0' },
      ],
      hooks: [],
      skills: [],
    })
    const checkUpdates = vi.fn().mockResolvedValue({
      plugins: [
        { name: 'pkg-a', source: 'package', enabled: true, canToggle: false, version: '1.0.0', outdated: true, updateTarget: 'pkg-a' },
      ],
      hooks: [],
      skills: [],
    })
    const update = vi.fn().mockResolvedValue({ ok: true })
    const opencodeFeatures = {
      plugins: { key: 'catalog.plugins', load: pluginsLoad },
      managePlugins: { key: 'catalog.plugins', manage: true, checkUpdates, update },
    }
    featureOverride.current = (id?: string) => (id === 'opencode' ? opencodeFeatures : undefined)
    useChatStore.setState({
      hooksVersion: 0, catalogs: undefined, conn: 'ready', sessionId: 'sess-1',
      ...connectedRuntime('opencode', { 'catalog.plugins': true, 'catalog.plugins.manage': true }),
      cwd: '/repo', statusText: '',
    })
    useUiStore.setState({ overlay: { kind: 'extensions', tab: 'plugins' } })

    render(<ExtensionsModal />)
    expect(await screen.findByText('pkg-a')).toBeVisible()
    expect(screen.queryByRole('button', { name: '启用' })).toBeNull()
    expect(screen.queryByRole('button', { name: '停用' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '检查更新' }))
    expect(await screen.findByRole('button', { name: '更新' })).toBeVisible()
    expect(checkUpdates).toHaveBeenCalledWith({ sessionId: 'sess-1', cwd: '/repo' })
    fireEvent.click(screen.getByRole('button', { name: '更新' }))
    expect(update).toHaveBeenCalledWith({ sessionId: 'sess-1', cwd: '/repo', targets: ['pkg-a'] })
  })

  it('Pi 插件通过 id 切换开关；canToggle=false 的 hook 不显示开关按钮', async () => {
    const pluginsLoad = vi.fn().mockResolvedValue({
      plugins: [{ id: '/ext/demo.ts', name: 'demo.ts', enabled: true, canToggle: true }],
      hooks: [],
      skills: [],
    })
    const togglePlugin = vi.fn().mockResolvedValue({ enabled: false })
    const hooksLoad = vi.fn().mockResolvedValue({
      hooks: [
        { name: 'global/local', event: 'PreInvocation', command: './a.sh', disabled: false, canToggle: true },
        { name: 'plugin/kit/hook', event: 'Stop', command: './b.sh', disabled: false, canToggle: false },
      ],
    })
    const piTestFeatures = {
      plugins: { key: 'pi.plugins', session: true, load: pluginsLoad },
      managePlugins: { key: 'pi.packages', session: true, manage: true, idle: true, toggle: togglePlugin },
      hooks: { key: 'catalog.hooks', session: true, load: hooksLoad },
      manageHooks: { key: 'catalog.hooks', session: true, manage: true, change: vi.fn() },
    }
    featureOverride.current = (id?: string) => (id === 'pi' ? piTestFeatures : undefined)
    useChatStore.setState({
      hooksVersion: 0, catalogs: undefined, conn: 'ready', sessionId: 'sess-1',
      ...connectedRuntime('pi', { 'pi.plugins': true, 'pi.packages': true, 'pi.packages.manage': true, 'catalog.hooks': true, 'catalog.hooks.manage': true }),
      cwd: '/repo', statusText: '',
    })
    useUiStore.setState({ overlay: { kind: 'extensions', tab: 'plugins' } })
    render(<ExtensionsModal />)
    expect(await screen.findByText('demo.ts')).toBeVisible()
    fireEvent.click(screen.getByRole('button', { name: '停用' }))
    await waitFor(() => {
      expect(togglePlugin).toHaveBeenCalledWith({ sessionId: 'sess-1', cwd: '/repo', name: 'demo.ts', id: '/ext/demo.ts', enabled: false })
    })
    fireEvent.click(screen.getByRole('button', { name: 'hooks' }))
    expect(await screen.findByText('plugin/kit/hook')).toBeVisible()
    expect(screen.getAllByRole('button', { name: '停用' })).toHaveLength(1)
  })
})
