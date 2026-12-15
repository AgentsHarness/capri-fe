import { describe, expect, it, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { SettingsModal } from './SettingsModal'
import { useChatStore } from '../../../store/chat'
import { useUiStore } from '../../../store/ui'
import { usePins } from '../../../store/historyPins'
import { useToastStore } from '../../../store/toast'
import { loadDefaultSelectedPermission } from '../../../lib/defaultSelectedPermission'
import { permissionOf } from '../../../store/chat/modeView'
import { connectedRuntime } from '../../../test/runtime'

const settingsMock = vi.hoisted(() => ({
  goalStatus: vi.fn(async () => ({ goal: null })),
  settings: vi.fn(),
  updateSettings: vi.fn(),
  setMode: vi.fn(async () => undefined),
  listCustomModels: vi.fn(async () => []),
  upsertCustomModel: vi.fn(async () => undefined),
  deleteCustomModel: vi.fn(async () => ({ defaultCleared: false })),
  onEvent: () => () => {},
  getHubUrl: () => '',
  prefsOrigin: vi.fn(() => ''),
  hubInfo: vi.fn(async () => ({ service: 'capri-hub', version: 'dev' })),
}))

vi.mock('../../../api/client', () => ({ transport: { ...settingsMock, providers: { grok: settingsMock } } }))

import { transport } from '../../../api/client'

const uiData = {
  permission_mode: 'ask',
  approval_mode: 'ask',
  yolo: false,
  page_flip_on_send: true,
  collapsed_edit_blocks: false,
  remember_tool_approvals: true,
  extra_ui_key: 'custom',
}

function openModal() {
  useUiStore.getState().openOverlay({ kind: 'settings' })
}

/** 左栏分类按钮（role=tab）。 */
function tab(name: string) {
  return screen.getByRole('tab', { name })
}

/** 打开设置并切到某个分类（等首屏数据落地，只读分类才有内容）。 */
async function openAt(name: string) {
  openModal()
  render(<SettingsModal />)
  await waitFor(() => expect(tab(name)).not.toBeNull())
  fireEvent.click(tab(name))
}

beforeEach(() => {
  vi.mocked(transport.providers.grok.settings).mockResolvedValue({ ui: { ...uiData }, session: {} })
  useChatStore.setState({
    ...connectedRuntime('grok', {
      'grok.settings': true, 'grok.settings.manage': true,
      'grok.models': true, 'grok.personas': true,
      'grok.mode': true, permissions: true,
      followUp: true, nativeFollowUpPreference: true,
    }),
    sessionId: 'sess-1', conn: 'ready',
    permissionMode: undefined,
  })
  useUiStore.setState({ overlay: null })
  useToastStore.setState({ toasts: [] })
  usePins.setState({
    fePrefs: {
      liteReplay: false,
      autoTodoNewSession: false,
      workspaceFullPath: false,
      entryFadeIn: true,
      streamTextSmooth: true,
      uiMotion: true,
      thoughtLines: 4,
      groupHoldMs: 1000,
    },
  })
  vi.mocked(transport.providers.grok.settings).mockReset()
  vi.mocked(transport.providers.grok.updateSettings).mockReset()
  vi.mocked(transport.prefsOrigin).mockReturnValue('')
  vi.mocked(transport.hubInfo).mockReset()
  vi.mocked(transport.hubInfo).mockResolvedValue({ service: 'capri-hub', version: 'dev' })
  vi.mocked(transport.providers.grok.setMode).mockReset()
  vi.mocked(transport.providers.grok.listCustomModels).mockReset()
  vi.mocked(transport.providers.grok.settings).mockResolvedValue({
    ui: { ...uiData },
  })
  vi.mocked(transport.providers.grok.updateSettings).mockImplementation(async (patch) => {
    // toolset 键独立回显，不混入 [ui]。
    const { toolset, ...uiPatch } = patch
    return {
      ui: { ...uiData, ...uiPatch },
      ...(toolset ? { toolset: { ask_user_question: { ...toolset.ask_user_question } } } : {}),
    }
  })
  vi.mocked(transport.providers.grok.listCustomModels).mockResolvedValue([])
})

describe('SettingsModal', () => {
  it('未打开 → null；F2 打开', () => {
    const { container } = render(<SettingsModal />)
    expect(container.firstChild).toBeNull()
    fireEvent.keyDown(window, { key: 'F2' })
    expect(useUiStore.getState().overlay?.kind).toBe('settings')
  })

  it('F2 在输入框聚焦时忽略；带修饰键忽略', () => {
    render(<SettingsModal />)
    const input = document.createElement('input')
    document.body.appendChild(input)
    fireEvent.keyDown(input, { key: 'F2' })
    expect(useUiStore.getState().overlay).toBeNull()
    fireEvent.keyDown(window, { key: 'F2', metaKey: true })
    expect(useUiStore.getState().overlay).toBeNull()
    fireEvent.keyDown(window, { key: 'F2' })
    expect(useUiStore.getState().overlay?.kind).toBe('settings')
    input.remove()
  })

  it('加载中显示 加载设置…', async () => {
    let resolveSettings: (v: unknown) => void = () => {}
    vi.mocked(transport.providers.grok.settings).mockReturnValue(
      new Promise((res) => {
        resolveSettings = res
      }) as never,
    )
    openModal()
    render(<SettingsModal />)
    expect(screen.getByText('加载设置…')).not.toBeNull()
    resolveSettings({ ui: { ...uiData } })
    await waitFor(() => expect(screen.queryByText('加载设置…')).toBeNull())
  })

  it('顶栏全宽，分类栏在 header 之下左右分区', async () => {
    openModal()
    const { container } = render(<SettingsModal />)
    await waitFor(() => expect(tab('会话与权限')).not.toBeNull())
    const dialog = container.querySelector('[role="dialog"]')!
    const header = dialog.querySelector('header')
    const tabs = dialog.querySelector('[role="tablist"]')
    const panel = dialog.querySelector('[role="tabpanel"]')
    expect(header).not.toBeNull()
    expect(tabs).not.toBeNull()
    expect(panel).not.toBeNull()
    const pos = (el: Element) =>
      [...dialog.querySelectorAll('*')].indexOf(el)
    expect(pos(header!)).toBeLessThan(pos(tabs!))
    expect(pos(tabs!)).toBeLessThan(pos(panel!))
  })

  it('左侧分类：只渲染选中分类，只读分组汇总进「高级」一栏', async () => {
    vi.mocked(transport.providers.grok.settings).mockResolvedValue({
      ui: { ...uiData },
      session: { some_value: 'hello' },
      models: { key1: { nested: true } },
      cli: { flag: true },
      features: { telemetry: false },
    })
    openModal()
    render(<SettingsModal />)
    await waitFor(() => expect(tab('会话与权限')).not.toBeNull())
    // 五个分类：偏好 / 管理 / 高级
    expect(
      screen.getAllByRole('tab').map((t) => t.getAttribute('aria-label')),
    ).toEqual(['会话与权限', '外观与显示', '模型', '访问与分享', '高级'])
    // 移动端短标签（均分 Tab，无需横向滑动）与桌面端长标签并存
    expect(
      screen.getAllByRole('tab').map((t) => t.querySelector('.sm\\:hidden')?.textContent),
    ).toEqual(['会话', '外观', '模型', '分享', '高级'])
    expect(
      screen.getAllByRole('tab').map((t) => t.querySelector('.hidden.sm\\:inline')?.textContent),
    ).toEqual(['会话与权限', '外观与显示', '模型', '访问与分享', '高级'])
    // 默认分类 = 会话与权限：可编辑行在，只读 dump 不在同一屏
    expect(screen.getByText('权限默认')).toBeInTheDocument()
    expect(screen.queryByText('extra_ui_key')).toBeNull()
    fireEvent.click(tab('高级'))
    // 切走后上一分类的内容不再渲染
    expect(screen.queryByText('权限默认')).toBeNull()
    // Host 配置分组各自成节，值都看得见
    expect(screen.getByText('Host 配置（只读）')).toBeInTheDocument()
    expect(screen.getByText(/^\[ui\]/)).toBeInTheDocument()
    expect(screen.getByText(/^\[session\]/)).toBeInTheDocument()
    expect(screen.getByText(/^\[models\]/)).toBeInTheDocument()
    expect(screen.getByText(/^\[cli\]/)).toBeInTheDocument()
    // host 返回的所有 config.toml 表都展示，不再只认四个白名单分组
    expect(screen.getByText(/^\[features\]/)).toBeInTheDocument()
    expect(screen.getByText('telemetry')).toBeInTheDocument()
    expect(screen.getByText('extra_ui_key')).toBeInTheDocument()
    expect(screen.getByText('hello')).toBeInTheDocument()
    expect(screen.getByText('{"nested":true}')).toBeInTheDocument()
    expect(screen.getByTitle('on（只读）')).toBeInTheDocument()
    // consumed 的 [ui] 标量不在这里重复出现（它们在「会话与权限 / 外观与显示」里编辑）
    expect(screen.queryByText('page_flip_on_send')).toBeNull()
  })

  it('分类内按小节分组：会话 / 外观 / 高级', async () => {
    openModal()
    render(<SettingsModal />)
    await waitFor(() => expect(tab('会话与权限')).not.toBeNull())
    for (const title of ['权限与审批', '会话行为', '提问卡片']) {
      expect(screen.getByText(title)).toBeInTheDocument()
    }
    fireEvent.click(tab('外观与显示'))
    for (const title of ['侧边栏', '滚动区与动画']) {
      expect(screen.getByText(title)).toBeInTheDocument()
    }
    expect(screen.getByText('精简回放')).toBeInTheDocument()
    fireEvent.click(tab('高级'))
    expect(screen.queryByText('历史加载')).toBeNull()
    expect(screen.getByText('Host 配置（只读）')).toBeInTheDocument()
  })

  it('高级展示任意表路径，且不重复列可编辑的 toolset.ask_user_question', async () => {
    vi.mocked(transport.providers.grok.settings).mockResolvedValue({
      ui: { extra_ui_key: 'x' },
      features: { telemetry: false },
      'subagents.toggle': { minimal: true },
      'mcp_servers.demo': { url: 'https://example.test' },
      toolset: { ask_user_question: { timeout_secs: 42 }, shell: 'bash' },
    })
    await openAt('高级')
    expect(screen.getByText('Host 配置（只读）')).toBeInTheDocument()
    expect(screen.getByText(/^\[features\]/)).toBeInTheDocument()
    expect(screen.getByText('telemetry')).toBeInTheDocument()
    expect(screen.getByText(/^\[subagents\.toggle\]/)).toBeInTheDocument()
    expect(screen.getByText(/^\[mcp_servers\.demo\]/)).toBeInTheDocument()
    expect(screen.getByText('https://example.test')).toBeInTheDocument()
    // [toolset] 的原始标量照常展示，ask_user_question 交给「会话与权限」分类。
    expect(screen.getByText('shell')).toBeInTheDocument()
    expect(screen.queryByText('timeout_secs')).toBeNull()
  })

  it('an independent driver can manage host goals without loading provider settings', async () => {
    useChatStore.setState({
      ...connectedRuntime('example', { 'host.goal': true, 'host.goal.manage': true }),
    })
    await openAt('高级')
    fireEvent.click(screen.getByRole('button', { name: '查看目标状态' }))
    await waitFor(() => expect(transport.goalStatus).toHaveBeenCalledWith('sess-1'))
    expect(transport.providers.grok.settings).not.toHaveBeenCalled()
  })

  it('没有只读键时仍可通过「高级」访问私有操作，精简回放在外观与显示里', async () => {
    // [ui] 全是 consumed 键（在「会话与权限 / 外观与显示」里编辑）、[session] 空
    vi.mocked(transport.providers.grok.settings).mockResolvedValue({
      ui: {
        permission_mode: 'ask',
        approval_mode: 'ask',
        yolo: false,
        page_flip_on_send: true,
        collapsed_edit_blocks: false,
        remember_tool_approvals: true,
      },
      session: {},
    })
    openModal()
    render(<SettingsModal />)
    await waitFor(() => expect(screen.getByText('权限默认')).not.toBeNull())
    fireEvent.click(tab('高级'))
    expect(screen.getByText(/人格/)).toBeInTheDocument()
    fireEvent.click(tab('外观与显示'))
    expect(screen.getByText('精简回放')).toBeInTheDocument()
    expect(screen.queryByText('Host 配置（只读）')).toBeNull()
  })

  it('左栏 ↑↓ 切换分类', async () => {
    openModal()
    render(<SettingsModal />)
    await waitFor(() => expect(tab('会话与权限')).not.toBeNull())
    fireEvent.keyDown(tab('会话与权限'), { key: 'ArrowDown' })
    expect(tab('外观与显示')).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('目录分组名')).toBeInTheDocument()
    fireEvent.keyDown(tab('外观与显示'), { key: 'ArrowUp' })
    expect(tab('会话与权限')).toHaveAttribute('aria-selected', 'true')
  })

  it('权限 pills：当前态高亮 + 点击 patch permission_mode', async () => {
    openModal()
    render(<SettingsModal />)
    await waitFor(() => expect(screen.getByText('权限默认')).not.toBeNull())
    const askBtn = screen.getByText('询问') as HTMLButtonElement
    expect(askBtn.className).toContain('text-gn-green')
    expect(askBtn.disabled).toBe(false)
    // 点击已选中项不重复请求
    fireEvent.click(askBtn)
    expect(transport.providers.grok.updateSettings).not.toHaveBeenCalled()
    fireEvent.click(screen.getByText('自动'))
    await waitFor(() => {
      expect(transport.providers.grok.updateSettings).toHaveBeenCalledWith({ permission_mode: 'auto' })
    })
    // applyLivePermission：setMode('auto') + store 切 auto
    expect(transport.providers.grok.setMode).toHaveBeenCalledWith('auto', 'sess-1')
    expect(useChatStore.getState().permissionMode).toBe('auto')
  })

  it('always-approve 使用协议约定的唯一拼法', async () => {
    vi.mocked(transport.providers.grok.setMode).mockResolvedValueOnce(undefined)
    openModal()
    render(<SettingsModal />)
    await waitFor(() => expect(screen.getByText('始终允许')).not.toBeNull())
    fireEvent.click(screen.getByText('始终允许'))
    await waitFor(() => {
      expect(useChatStore.getState().permissionMode).toBe('always-approve')
    })
    expect(transport.providers.grok.setMode).toHaveBeenCalledExactlyOnceWith('always-approve', 'sess-1')
  })

  it('always-approve 失败 → 错误 toast', async () => {
    vi.mocked(transport.providers.grok.setMode).mockRejectedValue(new Error('boom'))
    openModal()
    render(<SettingsModal />)
    await waitFor(() => expect(screen.getByText('始终允许')).not.toBeNull())
    fireEvent.click(screen.getByText('始终允许'))
    await waitFor(() => {
      expect(useToastStore.getState().toasts.length).toBe(1)
    })
    expect(useToastStore.getState().toasts[0].text).toContain('未能切到 always-approve')
    expect(permissionOf(useChatStore.getState())).toBe('ask')
  })

  it('bool 行切换 patch 并写入 settings 缓存', async () => {
    openModal()
    render(<SettingsModal />)
    await waitFor(() => expect(screen.getByTitle('remember_tool_approvals')).not.toBeNull())
    const group = () => screen.getByRole('radiogroup', { name: /审批条显示/ })
    const onTab = () => within(group()).getByRole('radio', { name: 'on' })
    const offTab = () => within(group()).getByRole('radio', { name: 'off' })
    expect(onTab().getAttribute('aria-checked')).toBe('true')
    expect(offTab().getAttribute('aria-checked')).toBe('false')
    fireEvent.click(offTab())
    await waitFor(() => {
      expect(transport.providers.grok.updateSettings).toHaveBeenCalledWith({ remember_tool_approvals: false })
    })
    // mock 回显 → 选中态切到 off
    await waitFor(() => expect(offTab().getAttribute('aria-checked')).toBe('true'))
  })

  it('updateSettings 失败 → toast', async () => {
    vi.mocked(transport.providers.grok.updateSettings).mockRejectedValue(new Error('patch failed'))
    openModal()
    render(<SettingsModal />)
    await waitFor(() => expect(screen.getByTitle('remember_tool_approvals')).not.toBeNull())
    const group = screen.getByRole('radiogroup', { name: /审批条显示/ })
    fireEvent.click(within(group).getByRole('radio', { name: 'off' }))
    await waitFor(() => {
      expect(useToastStore.getState().toasts[0]?.text).toBe('patch failed')
    })
  })

  it('follow_up pills：默认 queue 高亮；点击 patch follow_up_behavior 并回显选中', async () => {
    openModal()
    render(<SettingsModal />)
    await waitFor(() => expect(screen.getByText('忙时处理')).not.toBeNull())
    const queueBtn = () => screen.getByText('排队')
    const steerBtn = () => screen.getByText('引导')
    // 未配置（agent 默认 queue）→ queue 高亮，且非 disabled 避免半透明
    expect(queueBtn().className).toContain('text-gn-green')
    expect(queueBtn().className).toContain('cursor-default')
    expect((queueBtn() as HTMLButtonElement).disabled).toBe(false)
    expect(steerBtn().className).not.toContain('text-gn-green')
    // 点击已选中项不重复请求
    fireEvent.click(queueBtn())
    expect(transport.providers.grok.updateSettings).not.toHaveBeenCalled()
    fireEvent.click(steerBtn())
    await waitFor(() => {
      expect(transport.providers.grok.updateSettings).toHaveBeenCalledWith({ follow_up_behavior: 'steer' })
    })
    // mock 回显 patch → 选中态切到 steer，不再弹回
    await waitFor(() => expect(steerBtn().className).toContain('text-gn-green'))
  })

  it('follow_up 更新失败 → toast 展示 host 错误，选中态不跳变', async () => {
    vi.mocked(transport.providers.grok.updateSettings).mockRejectedValue(
      new Error('不允许的设置项 follow_up_behavior'),
    )
    openModal()
    render(<SettingsModal />)
    await waitFor(() => expect(screen.getByText('引导')).not.toBeNull())
    const queueBtn = () => screen.getByText('排队')
    fireEvent.click(screen.getByText('引导'))
    await waitFor(() => {
      expect(useToastStore.getState().toasts[0]?.text).toBe('不允许的设置项 follow_up_behavior')
    })
    // setData 未发生 → 仍停留在原选中态（queue）
    expect(queueBtn().className).toContain('text-gn-green')
  })

  it('工具调用密度：在外观与显示；默认档高亮，点选其他档 patch 并回显', async () => {
    await openAt('外观与显示')
    await waitFor(() => expect(screen.getByText('工具调用密度')).not.toBeNull())
    const compact = () => screen.getByText('compact（默认）')
    const detailed = () => screen.getByText('detail')
    // 未配置 → 默认档 compact-all-grouped 高亮
    expect(compact().className).toContain('text-gn-green')
    expect(detailed().className).not.toContain('text-gn-green')
    // 点已选中项不重复请求
    fireEvent.click(compact())
    expect(transport.providers.grok.updateSettings).not.toHaveBeenCalled()
    fireEvent.click(detailed())
    await waitFor(() => {
      expect(transport.providers.grok.updateSettings).toHaveBeenCalledWith({ tool_call_density: 'detailed' })
    })
    await waitFor(() => expect(detailed().className).toContain('text-gn-green'))
    // hint 跟着选中档位的说明走
    expect(screen.getByText(/编辑带 diff，命令带输出/)).toBeInTheDocument()
  })

  it('会话与权限不再渲染工具调用密度与发送后翻页', async () => {
    openModal()
    render(<SettingsModal />)
    await waitFor(() => expect(screen.getByText('权限默认')).not.toBeNull())
    expect(screen.queryByText('工具调用密度')).toBeNull()
    expect(screen.queryByTitle('发出 prompt 后把它钉到视口顶部')).toBeNull()
  })

  it('外观与显示：发送后翻页在分类内并可 patch page_flip_on_send', async () => {
    await openAt('外观与显示')
    const group = () => screen.getByRole('radiogroup', { name: '发出 prompt 后把它钉到视口顶部' })
    const onTab = () => within(group()).getByRole('radio', { name: 'on' })
    const offTab = () => within(group()).getByRole('radio', { name: 'off' })
    expect(onTab().getAttribute('aria-checked')).toBe('true')
    fireEvent.click(offTab())
    await waitFor(() => {
      expect(transport.providers.grok.updateSettings).toHaveBeenCalledWith({ page_flip_on_send: false })
    })
    await waitFor(() => expect(offTab().getAttribute('aria-checked')).toBe('true'))
  })

  it('外观与显示：目录分组名默认短名，切到全路径写入 FE 偏好', async () => {
    await openAt('外观与显示')
    const short = () => screen.getByText('短名')
    const full = () => screen.getByText('全路径')
    expect(short().className).toContain('text-gn-green')
    expect(full().className).not.toContain('text-gn-green')
    fireEvent.click(full())
    await waitFor(() => expect(usePins.getState().fePrefs.workspaceFullPath).toBe(true))
    expect(full().className).toContain('text-gn-green')
    expect(short().className).not.toContain('text-gn-green')
  })

  it('外观与显示：新块淡入默认开，切到 off 写入 FE 偏好', async () => {
    await openAt('外观与显示')
    const group = () =>
      screen.getByRole('radiogroup', { name: '新出现的滚动区块是否播放半透明淡入' })
    expect(within(group()).getByRole('radio', { name: 'on' })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    fireEvent.click(within(group()).getByRole('radio', { name: 'off' }))
    await waitFor(() => expect(usePins.getState().fePrefs.entryFadeIn).toBe(false))
    expect(within(group()).getByRole('radio', { name: 'off' })).toHaveAttribute(
      'aria-checked',
      'true',
    )
  })

  it('外观与显示：出字平滑默认开，切到 off 写入 FE 偏好', async () => {
    await openAt('外观与显示')
    const group = () =>
      screen.getByRole('radiogroup', { name: '流式思考和回答的新增文字是否半透明淡入' })
    expect(within(group()).getByRole('radio', { name: 'on' })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    fireEvent.click(within(group()).getByRole('radio', { name: 'off' }))
    await waitFor(() => expect(usePins.getState().fePrefs.streamTextSmooth).toBe(false))
    expect(within(group()).getByRole('radio', { name: 'off' })).toHaveAttribute(
      'aria-checked',
      'true',
    )
  })

  it('外观与显示：展开/弹窗动画默认开，切到 off 写入 FE 偏好', async () => {
    await openAt('外观与显示')
    const group = () =>
      screen.getByRole('radiogroup', {
        name: '条目展开/收起与弹窗打开时是否播放过渡动画',
      })
    expect(within(group()).getByRole('radio', { name: 'on' })).toHaveAttribute(
      'aria-checked',
      'true',
    )
    fireEvent.click(within(group()).getByRole('radio', { name: 'off' }))
    await waitFor(() => expect(usePins.getState().fePrefs.uiMotion).toBe(false))
    expect(within(group()).getByRole('radio', { name: 'off' })).toHaveAttribute(
      'aria-checked',
      'true',
    )
  })

  it('外观与显示：思考活动区行数提供 1–20，默认 4，切换写入 FE 偏好', async () => {
    await openAt('外观与显示')
    const select = screen.getByRole('combobox', {
      name: '思考活动区显示行数',
    }) as HTMLSelectElement
    expect(select.value).toBe('4')
    expect(within(select).getAllByRole('option')).toHaveLength(20)
    fireEvent.change(select, { target: { value: '20' } })
    await waitFor(() => expect(usePins.getState().fePrefs.thoughtLines).toBe(20))
    expect(select.value).toBe('20')
  })

  it('加载失败 → 错误 + 重试', async () => {
    vi.mocked(transport.providers.grok.settings).mockRejectedValueOnce(new Error('net down')).mockResolvedValueOnce({
      ui: { ...uiData },
    })
    openModal()
    render(<SettingsModal />)
    await waitFor(() => expect(screen.getByText('net down')).not.toBeNull())
    fireEvent.click(screen.getByText('重试'))
    await waitFor(() => expect(screen.getByText('权限默认')).not.toBeNull())
  })

  it('Esc 关闭', async () => {
    openModal()
    render(<SettingsModal />)
    await waitFor(() => expect(screen.getByRole('dialog')).not.toBeNull())
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(useUiStore.getState().overlay).toBeNull()
  })

  it('关闭按钮关闭', async () => {
    openModal()
    render(<SettingsModal />)
    await waitFor(() => expect(screen.getByRole('dialog')).not.toBeNull())
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(useUiStore.getState().overlay).toBeNull()
  })

  it('backdrop mousedown 关闭（点击面板内部不关）', async () => {
    openModal()
    const { container } = render(<SettingsModal />)
    await waitFor(() => expect(screen.getByRole('dialog')).not.toBeNull())
    fireEvent.mouseDown(container.firstChild as Element)
    expect(useUiStore.getState().overlay).toBeNull()
    openModal()
    const { container: c2 } = render(<SettingsModal />)
    await waitFor(() => expect(c2.firstChild).not.toBeNull())
    const panel = c2.querySelector('[tabindex="-1"]') as Element
    fireEvent.mouseDown(panel)
    expect(useUiStore.getState().overlay?.kind).toBe('settings')
  })

  it('会话与权限：auto_todo_new_session 切换', async () => {
    await openAt('会话与权限')
    const group = () =>
      screen.getByRole('radiogroup', { name: '发起新对话时自动将其设为待办，改动即时生效' })
    const onTab = () => within(group()).getByRole('radio', { name: 'on' })
    const offTab = () => within(group()).getByRole('radio', { name: 'off' })
    // 默认 off；点击开启
    expect(offTab().getAttribute('aria-checked')).toBe('true')
    fireEvent.click(onTab())
    expect(onTab().getAttribute('aria-checked')).toBe('true')
    // 再次点击关闭
    fireEvent.click(offTab())
    expect(offTab().getAttribute('aria-checked')).toBe('true')
  })

  it('会话与权限：default_selected_permission 默认高亮 + 点击持久化', async () => {
    await openAt('会话与权限')
    const pill = (label: string) => screen.getByText(label)
    // 未设置 → 默认 always_allow_all_sessions 高亮
    expect(pill('始终允许（所有会话）').className).toContain('text-gn-green')
    expect(loadDefaultSelectedPermission()).toBe('always_allow_all_sessions')
    // 点「拒绝」→ 高亮切换 + 持久化
    fireEvent.click(pill('拒绝'))
    expect(pill('拒绝').className).toContain('text-gn-green')
    expect(pill('始终允许（所有会话）').className).not.toContain('text-gn-green')
    expect(loadDefaultSelectedPermission()).toBe('reject')
    // 文案讲清审批默认选项
    expect(screen.getByText(/审批弹窗里默认选中哪一行/)).not.toBeNull()
    // 其它两个选项也在
    expect(pill('始终允许本命令')).not.toBeNull()
    expect(pill('仅允许一次')).not.toBeNull()
  })

  it('timeout_enabled 开关 patch toolset 并回显', async () => {
    vi.mocked(transport.providers.grok.settings).mockResolvedValue({
      ui: { ...uiData },
      toolset: { ask_user_question: { timeout_enabled: true, timeout_secs: 60 } },
    })
    openModal()
    render(<SettingsModal />)
    const group = () => screen.getByRole('radiogroup', { name: /提问卡片超时是否武装/ })
    const onTab = () => within(group()).getByRole('radio', { name: 'on' })
    const offTab = () => within(group()).getByRole('radio', { name: 'off' })
    await waitFor(() => expect(tab('会话与权限')).not.toBeNull())
    fireEvent.click(tab('会话与权限'))
    expect(onTab().getAttribute('aria-checked')).toBe('true')
    fireEvent.click(offTab())
    await waitFor(() => {
      expect(transport.providers.grok.updateSettings).toHaveBeenCalledWith({
        toolset: { ask_user_question: { timeout_enabled: false } },
      })
    })
    // mock 回显 → 选中态落到 off
    await waitFor(() => expect(offTab().getAttribute('aria-checked')).toBe('true'))
  })

  it('timeout_secs 输入 Enter 提交；非法值不提交', async () => {
    vi.mocked(transport.providers.grok.settings).mockResolvedValue({
      ui: { ...uiData },
      toolset: { ask_user_question: { timeout_enabled: true, timeout_secs: 60 } },
    })
    openModal()
    render(<SettingsModal />)
    await waitFor(() => expect(tab('会话与权限')).not.toBeNull())
    fireEvent.click(tab('会话与权限'))
    const inputEl = (await screen.findByPlaceholderText('1800')) as HTMLInputElement
    expect(inputEl.value).toBe('60')
    fireEvent.change(inputEl, { target: { value: '123' } })
    fireEvent.keyDown(inputEl, { key: 'Enter' })
    await waitFor(() => {
      expect(transport.providers.grok.updateSettings).toHaveBeenCalledWith({
        toolset: { ask_user_question: { timeout_secs: 123 } },
      })
    })
    // 非法值（0）→ 本地拦截，不发 patch
    fireEvent.change(inputEl, { target: { value: '0' } })
    fireEvent.keyDown(inputEl, { key: 'Enter' })
    fireEvent.blur(inputEl)
    expect(transport.providers.grok.updateSettings).toHaveBeenCalledTimes(1)
  })

  it('右上角版本号徽标接的是构建期注入的 __APP_VERSION__', async () => {
    openModal()
    render(<SettingsModal />)
    await waitFor(() => expect(screen.getByRole('dialog')).not.toBeNull())
    // vitest.config 把 __APP_VERSION__ 注入为 'test'，这条断言钉住徽标读的
    // 是这个构建期常量——换成运行期数据源（如 host 上报）就会红。vite 侧
    // 的取值口径（APP_VERSION ?? package.json）由构建产物校验覆盖。
    expect(screen.getByText('vtest')).toBeInTheDocument()
  })

  it('hub 模式在版本徽标里追加 Hub 版本；local 模式不请求', async () => {
    vi.mocked(transport.prefsOrigin).mockReturnValue('https://hub.example')
    vi.mocked(transport.hubInfo).mockResolvedValue({ service: 'capri-hub', version: 'v0.5.0' })
    openModal()
    render(<SettingsModal />)
    await waitFor(() => expect(screen.getByText('Hub v0.5.0')).toBeInTheDocument())
    expect(transport.hubInfo).toHaveBeenCalledTimes(1)
  })

  it('local 模式没有 hub：不请求 /api/info，只显示 FE 版本', async () => {
    openModal()
    render(<SettingsModal />)
    await waitFor(() => expect(screen.getByRole('dialog')).not.toBeNull())
    expect(transport.hubInfo).not.toHaveBeenCalled()
    expect(screen.getByText('vtest')).toBeInTheDocument()
  })

  it('移动端分类做成 tab：满宽等分短文案，避免横向滑动', async () => {
    openModal()
    const { container } = render(<SettingsModal />)
    await waitFor(() => expect(tab('会话与权限')).not.toBeNull())

    const tablist = container.querySelector('[role="tablist"]')!
    const tabsContainer = tablist.firstElementChild as HTMLElement
    // 容器使用 w-full（移动端满宽），而非 min-w-max（避免强制超出视口横向滑动）
    expect(tabsContainer.className).toContain('w-full')
    expect(tabsContainer.className).not.toContain('min-w-max')

    const tabs = screen.getAllByRole('tab')
    for (const t of tabs) {
      // 每个 tab 均分宽度且文字居中
      expect(t.className).toContain('flex-1')
      expect(t.className).toContain('text-center')
    }
  })
})
