import { describe, expect, it, vi, beforeEach } from 'vitest'
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { SettingsModal } from './SettingsModal'
import { useChatStore } from '../../../store/chat'
import { useUiStore } from '../../../store/ui'
import { useThemeStore } from '../../../store/theme'
import { usePins } from '../../../store/historyPins'
import { useToastStore } from '../../../store/toast'
import { loadDefaultSelectedPermission } from '../../../lib/defaultSelectedPermission'
import { permissionOf } from '../../../store/chat/modeView'
import { connectedRuntime, runtimeInfo } from '../../../test/runtime'
import { runtimeDefault, setRuntimeDefault, runtimeFollowUp } from '../../../store/chat/runtimes'
import { queueAccess } from '../../../store/chat/queueAccess'
import { applyUiSettings, uiSettings } from '../../../store/settings'
import type { RuntimeModels } from '../../../api/rpc/runtimes'

const settingsMock = vi.hoisted(() => ({
  runtimeModels: vi.fn(),
  listModelFilters: vi.fn(async () => ({ hidden: [], disabled: [] })),
  getConnectionMode: () => 'local',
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

async function openAt(name: string) {
  openModal()
  render(<SettingsModal />)
  await act(async () => { fireEvent.click(tab(name)) })
}

function selectAgent(id: string) {
  fireEvent.change(screen.getByRole('combobox', { name: '选择 Agent' }), { target: { value: id } })
}

beforeEach(() => {
  vi.mocked(transport.runtimeModels).mockReset().mockResolvedValue({ availableModels: [] })
  vi.mocked(transport.providers.grok.settings).mockResolvedValue({ ui: { ...uiData }, session: {} })
  useChatStore.setState({
    ...connectedRuntime('grok', {
      'grok.settings': true, 'grok.settings.manage': true,
      'grok.models': true, 'grok.personas': true,
      'grok.mode': true, permissions: true,
      followUp: true, nativeFollowUpPreference: true,
    }),
    sessions: [{ sessionId: 'sess-1', runtimeId: 'grok' }],
    selectedHostId: 'h', currentModelId: undefined, pendingModel: undefined,
    modelCatalogScope: undefined, runtimeModelRevision: undefined,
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
  it('按可用分类搜索，清空搜索时保持设置打开，回车可切换到匹配的分类', () => {
    const { preference, setTheme } = useThemeStore.getState()
    setTheme('codex')
    openModal()
    const view = render(<SettingsModal role="user" />)
    try {
      const search = screen.getByRole('searchbox')
      fireEvent.change(search, { target: { value: '访客' } })
      expect(screen.queryAllByRole('tab')).toHaveLength(0)
      fireEvent.keyDown(search, { key: 'Escape' })
      expect(screen.getAllByRole('tab')).toHaveLength(4)
      fireEvent.change(search, { target: { value: '  CoDeX  ' } })
      fireEvent.keyDown(search, { key: 'Enter' })
      expect(document.activeElement).toBe(tab('外观与显示'))
      fireEvent.change(screen.getByRole('combobox', { name: '界面主题' }), { target: { value: 'groknight' } })
      expect(useThemeStore.getState().preference).toBe('groknight')
      expect(tab('外观与显示').getAttribute('aria-selected')).toBe('true')
    } finally {
      view.unmount()
      setTheme(preference)
    }
  })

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
    await openAt('Agent 设置')
    expect(screen.getByText('加载设置…')).not.toBeNull()
    resolveSettings({ ui: { ...uiData } })
    await waitFor(() => expect(screen.queryByText('加载设置…')).toBeNull())
  })

  it('顶栏全宽，分类栏在 header 之下左右分区', async () => {
    openModal()
    const { container } = render(<SettingsModal />)
    await waitFor(() => expect(tab('通用设置')).not.toBeNull())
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

  it('通用设置独立加载，切换到 Agent 后按需读取其权限设置和 config.toml', async () => {
    vi.mocked(transport.providers.grok.settings).mockResolvedValue({
      ui: { ...uiData },
      session: { some_value: 'hello' },
      models: { key1: { nested: true } },
      cli: { flag: true },
      features: { telemetry: false },
    })
    openModal()
    render(<SettingsModal />)
    expect(tab('通用设置')).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByTitle('auto_todo_new_session')).toBeInTheDocument()
    expect(screen.queryByTitle('permission_mode')).toBeNull()
    expect(transport.providers.grok.settings).not.toHaveBeenCalled()
    fireEvent.click(tab('Agent 设置'))
    expect(await screen.findByTitle('permission_mode')).toBeInTheDocument()
    expect(screen.queryByTitle('auto_todo_new_session')).toBeNull()
    fireEvent.click(screen.getByText('Host 配置（只读）'))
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
    expect(screen.queryByText('page_flip_on_send')).toBeNull()
  })

  it('通用外观偏好独立于 Agent 的原生显示配置', async () => {
    await openAt('外观与显示')
    expect(screen.getByTitle('lite_replay')).toBeInTheDocument()
    expect(screen.queryByTitle('page_flip_on_send')).toBeNull()
    expect(transport.providers.grok.settings).not.toHaveBeenCalled()
    fireEvent.click(tab('Agent 设置'))
    expect(await screen.findByTitle('page_flip_on_send')).toBeInTheDocument()
    expect(screen.queryByTitle('lite_replay')).toBeNull()
  })

  it('所选 Agent 的只读配置保留任意表路径，过滤可编辑的 toolset.ask_user_question', async () => {
    vi.mocked(transport.providers.grok.settings).mockResolvedValue({
      ui: { extra_ui_key: 'x' },
      features: { telemetry: false },
      'subagents.toggle': { minimal: true },
      'mcp_servers.demo': { url: 'https://example.test' },
      toolset: { ask_user_question: { timeout_secs: 42 }, shell: 'bash' },
    })
    await openAt('Agent 设置')
    fireEvent.click(await screen.findByText('Host 配置（只读）'))
    expect(screen.getByText(/^\[features\]/)).toBeInTheDocument()
    expect(screen.getByText('telemetry')).toBeInTheDocument()
    expect(screen.getByText(/^\[subagents\.toggle\]/)).toBeInTheDocument()
    expect(screen.getByText(/^\[mcp_servers\.demo\]/)).toBeInTheDocument()
    expect(screen.getByText('https://example.test')).toBeInTheDocument()
    expect(screen.getByText('shell')).toBeInTheDocument()
    expect(screen.queryByText('timeout_secs')).toBeNull()
  })

  it('只有目标授权的 Agent 不请求原生配置或模型目录', async () => {
    useChatStore.setState({
      ...connectedRuntime('example', { 'host.goal': true, 'host.goal.manage': true }),
      sessions: [{ sessionId: 'sess-1', runtimeId: 'example' }],
    })
    await openAt('Agent 设置')
    expect(screen.queryByRole('tab', { name: '高级' })).toBeNull()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('spinbutton')).toBeNull()
    expect(transport.providers.grok.settings).not.toHaveBeenCalled()
    expect(transport.runtimeModels).not.toHaveBeenCalled()
  })

  it('没有只读键时隐藏配置摘要，私有命令授权不引入操作入口', async () => {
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
    await openAt('Agent 设置')
    await screen.findByTitle('permission_mode')
    expect(screen.queryByText('Host 配置（只读）')).toBeNull()
    expect(screen.queryByRole('tab', { name: '高级' })).toBeNull()
    expect(screen.queryByRole('button', { name: /Persona/ })).toBeNull()
  })

  it('左栏 ↑↓ 切换分类', async () => {
    openModal()
    render(<SettingsModal />)
    await waitFor(() => expect(tab('通用设置')).not.toBeNull())
    fireEvent.keyDown(tab('通用设置'), { key: 'ArrowDown' })
    expect(tab('外观与显示')).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByText('目录分组名')).toBeInTheDocument()
    fireEvent.keyDown(tab('外观与显示'), { key: 'ArrowUp' })
    expect(tab('通用设置')).toHaveAttribute('aria-selected', 'true')
  })

  it('权限 pills：当前态高亮 + 点击 patch permission_mode', async () => {
    await openAt('Agent 设置')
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
    await openAt('Agent 设置')
    await waitFor(() => expect(screen.getByText('始终允许')).not.toBeNull())
    fireEvent.click(screen.getByText('始终允许'))
    await waitFor(() => {
      expect(useChatStore.getState().permissionMode).toBe('always-approve')
    })
    expect(transport.providers.grok.setMode).toHaveBeenCalledExactlyOnceWith('always-approve', 'sess-1')
  })

  it('always-approve 失败 → 错误 toast', async () => {
    vi.mocked(transport.providers.grok.setMode).mockRejectedValue(new Error('boom'))
    await openAt('Agent 设置')
    await waitFor(() => expect(screen.getByText('始终允许')).not.toBeNull())
    fireEvent.click(screen.getByText('始终允许'))
    await waitFor(() => {
      expect(useToastStore.getState().toasts.length).toBe(1)
    })
    expect(useToastStore.getState().toasts[0].text).toContain('未能切到 always-approve')
    expect(permissionOf(useChatStore.getState())).toBe('ask')
  })

  it('bool 行切换 patch 并写入 settings 缓存', async () => {
    await openAt('Agent 设置')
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
    await openAt('Agent 设置')
    await waitFor(() => expect(screen.getByTitle('remember_tool_approvals')).not.toBeNull())
    const group = screen.getByRole('radiogroup', { name: /审批条显示/ })
    fireEvent.click(within(group).getByRole('radio', { name: 'off' }))
    await waitFor(() => {
      expect(useToastStore.getState().toasts[0]?.text).toBe('patch failed')
    })
  })

  it('follow_up pills：默认 queue 高亮；点击 patch follow_up_behavior 并回显选中', async () => {
    await openAt('Agent 设置')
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

  it('follow_up 更新失败后保留选中态，直到重新读取 Host 设置才允许再次提交', async () => {
    vi.mocked(transport.providers.grok.updateSettings).mockRejectedValue(
      new Error('不允许的设置项 follow_up_behavior'),
    )
    await openAt('Agent 设置')
    const steer = await screen.findByRole('radio', { name: '引导' })
    let finish!: (value: { ui: typeof uiData }) => void
    vi.mocked(transport.providers.grok.settings).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    await act(async () => { fireEvent.click(steer) })
    expect(useToastStore.getState().toasts[0]?.text).toBe('不允许的设置项 follow_up_behavior')
    expect(screen.getByRole('radio', { name: '排队' })).toBeChecked()
    expect(steer).toBeDisabled()
    fireEvent.click(steer)
    expect(transport.providers.grok.updateSettings).toHaveBeenCalledTimes(1)

    await act(async () => finish({ ui: { ...uiData, remember_tool_approvals: false } }))
    expect(screen.getByRole('radio', { name: '排队' })).toBeChecked()
    expect(steer).toBeEnabled()
    const approvals = screen.getByRole('radiogroup', { name: /审批条显示/ })
    expect(within(approvals).getByRole('radio', { name: 'off' })).toBeChecked()
  })

  it('工具调用密度：在外观与显示；默认档高亮，点选其他档 patch 并回显', async () => {
    await openAt('Agent 设置')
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

  it('Agent 设置：发送后翻页可 patch page_flip_on_send', async () => {
    await openAt('Agent 设置')
    await screen.findByTitle('page_flip_on_send')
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
    await openAt('Agent 设置')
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

  it('通用设置：auto_todo_new_session 切换', async () => {
    await openAt('通用设置')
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

  it('通用设置：default_selected_permission 默认高亮 + 点击持久化', async () => {
    await openAt('通用设置')
    const pill = (label: string) => screen.getByText(label)
    // 未设置 → 默认 always_allow_all_sessions 高亮
    expect(pill('始终允许（所有会话）').className).toContain('text-gn-green')
    expect(loadDefaultSelectedPermission()).toBe('always_allow_all_sessions')
    // 点「拒绝」→ 高亮切换 + 持久化
    fireEvent.click(pill('拒绝'))
    expect(pill('拒绝').className).toContain('text-gn-green')
    expect(pill('始终允许（所有会话）').className).not.toContain('text-gn-green')
    expect(loadDefaultSelectedPermission()).toBe('reject')
    // 其它两个选项也在
    expect(pill('始终允许本命令')).not.toBeNull()
    expect(pill('仅允许一次')).not.toBeNull()
  })

  it('timeout_enabled 开关 patch toolset 并回显', async () => {
    vi.mocked(transport.providers.grok.settings).mockResolvedValue({
      ui: { ...uiData },
      toolset: { ask_user_question: { timeout_enabled: true, timeout_secs: 60 } },
    })
    await openAt('Agent 设置')
    const group = () => screen.getByRole('radiogroup', { name: /提问卡片超时是否武装/ })
    const onTab = () => within(group()).getByRole('radio', { name: 'on' })
    const offTab = () => within(group()).getByRole('radio', { name: 'off' })
    await screen.findByTitle('toolset.ask_user_question.timeout_enabled')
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
    await openAt('Agent 设置')
    await screen.findByTitle('toolset.ask_user_question.timeout_enabled')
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
    await waitFor(() => expect(tab('通用设置')).not.toBeNull())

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

const modelCaps = { modelPreview: true, modelSwitch: true, modelPreference: true, reasoningEffort: true }
const pi = runtimeInfo('pi', { ...modelCaps, steer: true, followUp: true })
const grok = runtimeInfo('grok', {
  'grok.mode': true, permissions: true, 'grok.settings': true, 'grok.settings.manage': true,
  'grok.models': true, 'grok.models.manage': true, followUp: true, nativeFollowUpPreference: true,
})
const catalog: RuntimeModels = {
  currentModelId: 'pi/base',
  availableModels: [
    { modelId: 'pi/base', name: 'Base' },
    { modelId: 'pi/tuned', name: 'Tuned', reasoningEfforts: ['off', 'high'], contextWindows: [4096, 8192] },
    { modelId: 'pi/hidden', name: 'Hidden', available: false },
  ],
}

describe('Agent settings scope', () => {
  it('为另一 Agent 设置和清除浏览器默认模型与跟进偏好，当前会话、待选运行时与其他设备保持独立', async () => {
    vi.mocked(transport.runtimeModels).mockResolvedValue(catalog)
    useChatStore.setState({ runtimes: [grok, pi], currentModelId: 'grok/live', runtimeChoice: 'pi' })
    setRuntimeDefault('h', 'grok', { modelId: 'grok/default' })
    setRuntimeDefault('elsewhere', 'pi', { modelId: 'pi/remote' })
    await openAt('Agent 设置')
    expect(screen.getByRole('combobox', { name: '选择 Agent' })).toHaveValue('grok')
    selectAgent('pi')
    const model = await screen.findByRole('combobox', { name: '浏览器默认模型' })
    expect(transport.runtimeModels).toHaveBeenCalledExactlyOnceWith('pi')
    expect(within(model).queryByRole('option', { name: 'Hidden' })).toBeNull()
    expect(screen.queryByTitle('permission_mode')).toBeNull()
    fireEvent.change(model, { target: { value: 'pi/tuned' } })
    fireEvent.change(screen.getByLabelText('默认推理强度'), { target: { value: 'off' } })
    fireEvent.change(screen.getByLabelText('默认上下文窗口'), { target: { value: '8192' } })
    expect(runtimeDefault('h', 'pi')).toEqual({ modelId: 'pi/tuned', reasoningEffort: 'off', contextWindow: 8192 })
    fireEvent.click(screen.getByRole('radio', { name: '引导' }))
    const state = useChatStore.getState()
    expect(runtimeFollowUp({ ...state, sessionId: undefined })).toBe('steer')
    expect(queueAccess(state).preference).toBe('queue')
    expect(transport.providers.grok.updateSettings).not.toHaveBeenCalled()
    fireEvent.change(model, { target: { value: 'pi/base' } })
    expect(runtimeDefault('h', 'pi')?.reasoningEffort).toBeUndefined()
    expect(runtimeDefault('h', 'pi')?.contextWindow).toBeUndefined()
    fireEvent.click(screen.getByRole('button', { name: '清除浏览器默认模型' }))
    expect(runtimeDefault('h', 'pi')).toBeUndefined()
    expect(runtimeDefault('h', 'grok')?.modelId).toBe('grok/default')
    expect(runtimeDefault('elsewhere', 'pi')?.modelId).toBe('pi/remote')
    expect(useChatStore.getState()).toMatchObject({ sessionId: 'sess-1', runtimeChoice: 'pi', currentModelId: 'grok/live' })
  })

  it('空白会话跟随浏览器默认模型的变化，显式草稿优先', async () => {
    vi.mocked(transport.runtimeModels).mockResolvedValue(catalog)
    useChatStore.setState({ sessionId: undefined, runtimeChoice: 'pi', runtimes: [pi] })
    await openAt('Agent 设置')
    const model = await screen.findByRole('combobox', { name: '浏览器默认模型' })
    fireEvent.change(model, { target: { value: 'pi/tuned' } })
    expect(useChatStore.getState().currentModelId).toBe('pi/tuned')
    fireEvent.click(screen.getByRole('button', { name: '清除浏览器默认模型' }))
    expect(useChatStore.getState().currentModelId).toBe('pi/base')
    const pendingModel = { modelId: 'pi/base' }
    act(() => useChatStore.setState({ pendingModel }))
    fireEvent.change(model, { target: { value: 'pi/tuned' } })
    expect(useChatStore.getState()).toMatchObject({ currentModelId: 'pi/base', pendingModel })
    expect(runtimeDefault('h', 'pi')?.modelId).toBe('pi/tuned')
  })

  it('只读模型目录不提供默认模型，无法预览时仍能清除已存选择', async () => {
    useChatStore.setState({ runtimes: [
      runtimeInfo('grok', { ...modelCaps, modelSwitch: false }),
      runtimeInfo('pi', { ...modelCaps, modelPreview: false }),
    ] })
    setRuntimeDefault('h', 'pi', { modelId: 'missing' })
    await openAt('Agent 设置')
    expect(screen.queryByLabelText('浏览器默认模型')).toBeNull()
    selectAgent('pi')
    expect(transport.runtimeModels).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '清除浏览器默认模型' }))
    expect(runtimeDefault('h', 'pi')).toBeUndefined()
    expect(screen.queryByLabelText('清除浏览器默认模型')).toBeNull()
  })

  it('旧档位和窗口已撤回时仍可直接改选当前目录的档位', async () => {
    vi.mocked(transport.runtimeModels).mockResolvedValue(catalog)
    useChatStore.setState({ sessionId: undefined, runtimeChoice: 'pi', runtimes: [pi] })
    setRuntimeDefault('h', 'pi', { modelId: 'pi/tuned', reasoningEffort: 'retired', contextWindow: 1024 })
    await openAt('Agent 设置')
    fireEvent.change(await screen.findByLabelText('默认推理强度'), { target: { value: 'high' } })
    expect(runtimeDefault('h', 'pi')).toEqual({ modelId: 'pi/tuned', reasoningEffort: 'high' })
  })

  it('目录失败可重试，迟到的旧 Agent 目录不能覆盖新 Agent', async () => {
    let finish!: (data: RuntimeModels) => void
    vi.mocked(transport.runtimeModels)
      .mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
      .mockRejectedValueOnce(new Error('preview failed'))
      .mockResolvedValueOnce(catalog)
    useChatStore.setState({ runtimes: [runtimeInfo('grok', modelCaps), pi] })
    await openAt('Agent 设置')
    selectAgent('pi')
    fireEvent.click(await screen.findByRole('button', { name: '重新加载模型' }))
    const model = await screen.findByRole('combobox', { name: '浏览器默认模型' })
    await act(async () => finish({ availableModels: [{ modelId: 'stale', name: 'Old' }] }))
    expect(within(model).queryByRole('option', { name: 'Old' })).toBeNull()
    fireEvent.change(model, { target: { value: 'pi/base' } })
    expect(runtimeDefault('h', 'pi')?.modelId).toBe('pi/base')
    expect(runtimeDefault('h', 'grok')).toBeUndefined()
  })

  it('从 Pi 查看 Grok 并修改原生权限和自定义模型，保留 Pi 的缓存和会话', async () => {
    useChatStore.setState({
      runtimes: [grok, pi], runtimeChoice: 'pi', sessions: [{ sessionId: 'sess-1', runtimeId: 'pi' }],
      currentModelId: 'pi/live', runtimeModelRevision: 19,
    })
    applyUiSettings({ sentinel: true })
    vi.mocked(transport.providers.grok.listCustomModels).mockResolvedValue([{ id: 'grok/byok', name: 'Local' }])
    await openAt('Agent 设置')
    selectAgent('grok')
    fireEvent.click(await screen.findByRole('radio', { name: '自动' }))
    await waitFor(() => expect(screen.getByRole('radio', { name: '自动' })).toHaveAttribute('aria-checked', 'true'))
    expect(transport.providers.grok.updateSettings).toHaveBeenCalledExactlyOnceWith({ permission_mode: 'auto' })
    expect(transport.providers.grok.setMode).not.toHaveBeenCalled()
    expect(uiSettings()).toEqual({ sentinel: true })
    fireEvent.click(screen.getByRole('button', { name: '自定义模型' }))
    fireEvent.click(await screen.findByRole('button', { name: '删除' }))
    fireEvent.click(screen.getByRole('button', { name: '确定' }))
    await waitFor(() => expect(transport.providers.grok.deleteCustomModel).toHaveBeenCalledWith('grok/byok'))
    expect(useChatStore.getState()).toMatchObject({
      sessionId: 'sess-1', runtimeChoice: 'pi', permissionMode: undefined, currentModelId: 'pi/live', runtimeModelRevision: 19,
    })
  })

  it('更新权限途中切换设备，旧应答不能写入新会话的模式或 UI 缓存', async () => {
    let finish!: (value: { ui: typeof uiData }) => void
    vi.mocked(transport.providers.grok.updateSettings).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
    await openAt('Agent 设置')
    fireEvent.click(await screen.findByRole('radio', { name: '自动' }))
    act(() => useChatStore.setState({ selectedHostId: 'other' }))
    applyUiSettings({ sentinel: true })
    await act(async () => finish({ ui: { ...uiData, permission_mode: 'auto' } }))
    expect(transport.providers.grok.setMode).not.toHaveBeenCalled()
    expect(uiSettings()).toEqual({ sentinel: true })
    expect(screen.queryByRole('tab', { name: 'Agent 设置' })).toBeNull()
    expect(tab('通用设置')).toHaveAttribute('aria-selected', 'true')
  })
})
