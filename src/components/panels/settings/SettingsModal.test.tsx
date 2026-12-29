import { describe, expect, it, vi, beforeEach } from 'vitest'
import { act, render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { SettingsModal } from './SettingsModal'
import { SettingsHost } from './SettingsHost'
import { useChatStore } from '../../../store/chat'
import { useUiStore } from '../../../store/ui'
import { useThemeStore } from '../../../store/theme'
import { CAPABILITY_VERSION } from '../../../api/types/session.generated'
import type { HubPrefsDoc } from '../../../api/types'
import { usePins } from '../../../store/historyPins'
import { reuseLastSelectionKey } from '../../../store/prefsEntries'
import { useToastStore } from '../../../store/toast'
import { loadDefaultSelectedPermission } from '../../../lib/defaultSelectedPermission'
import { permissionOf } from '../../../store/chat/modeView'
import { connectedRuntime, runtimeInfo } from '../../../test/runtime'
import { queueAccess } from '../../../store/chat/queueAccess'
import { applyUiSettings, uiSettings } from '../../../store/settings'

const settingsMock = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  runtimeModels: vi.fn(),
  listModelFilters: vi.fn(async () => ({ hidden: [], disabled: [] })),
  getConnectionMode: () => 'local',
  settings: vi.fn(),
  updateSettings: vi.fn(),
  setRuntimeMode: vi.fn(async (_runtimeId: string, _sessionId: string, patch: { permission?: string }) => ({
    permission: patch.permission ?? 'normal',
    plan: false,
    options: [],
  })),
  listCustomModels: vi.fn(async () => []),
  upsertCustomModel: vi.fn(async () => undefined),
  deleteCustomModel: vi.fn(async () => ({ defaultCleared: false })),
  onEvent: () => () => {},
  getHubUrl: () => '',
  prefsOrigin: vi.fn(() => ''),
  putPrefs: vi.fn(async (prefs: HubPrefsDoc) => ({ prefs, version: 1 })),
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
    mode: 'local',
    ...connectedRuntime('grok', {
      'grok.settings': true, 'grok.settings.manage': true,
      'grok.models': true, 'grok.personas': true,
      'grok.mode': true, permissions: true, sessionModes: true,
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
    entries: {}, defaultsSync: undefined,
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
  vi.mocked(transport.setRuntimeMode).mockReset()
  vi.mocked(transport.setRuntimeMode).mockImplementation(async (_runtimeId, _sessionId, patch) => ({
    permission: patch.permission ?? 'normal',
    plan: false,
    options: [],
  }))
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
      expect(tab('Capri 设置')).toBeInTheDocument()
      expect(tab('账号')).toBeInTheDocument()
      fireEvent.change(search, { target: { value: '  CoDeX  ' } })
      fireEvent.keyDown(search, { key: 'Enter' })
      expect(document.activeElement).toBe(tab('外观与显示'))
      const mode = screen.getByRole('switch', { name: '深色模式' })
      expect(mode).toHaveAttribute('aria-checked', 'false')
      fireEvent.click(mode)
      expect(useThemeStore.getState().preference).toBe('codex-night')
      fireEvent.change(screen.getByRole('combobox', { name: '界面主题' }), { target: { value: 'grok' } })
      expect(useThemeStore.getState().preference).toBe('groknight')
      expect(tab('外观与显示').getAttribute('aria-selected')).toBe('true')
    } finally {
      view.unmount()
      setTheme(preference)
    }
  })

  it('从搜索进入 Capri 设置，切换分类时保留设备草稿，保存时只发送修改项', async () => {
    const api = settingsMock.apiFetch.mockReset().mockImplementation(async (path: string, init?: RequestInit) => {
      if (path === '/api/host/config') return Response.json({
        ok: true, capabilityVersion: CAPABILITY_VERSION,
        config: { host_name: 'Mac', port: 8765, ...JSON.parse(String(init?.body ?? '{}')) },
      })
      return Response.json({ ok: true, runtimes: [], capabilityVersion: CAPABILITY_VERSION })
    })
    const { preference, setTheme } = useThemeStore.getState()
    setTheme('codex')
    openModal()
    const view = render(<SettingsModal />)
    try {
      const search = screen.getByRole('searchbox')
      fireEvent.change(search, { target: { value: '代理' } })
      expect(api).not.toHaveBeenCalled()
      fireEvent.keyDown(search, { key: 'Enter' })
      fireEvent.change(await screen.findByLabelText('设备显示名'), { target: { value: 'Studio' } })
      fireEvent.click(tab('通用设置'))
      expect(screen.queryByRole('button', { name: '保存' })).toBeNull()
      fireEvent.click(tab('Capri 设置'))
      expect(screen.getByLabelText('设备显示名')).toHaveValue('Studio')
      fireEvent.click(screen.getByRole('button', { name: '保存' }))
      await screen.findByText('已保存。')
      const writes = api.mock.calls.filter(([, init]) => init?.method === 'POST')
      expect(writes).toHaveLength(1)
      expect(JSON.parse(writes[0][1].body)).toEqual({ host_name: 'Studio' })
    } finally {
      view.unmount()
      setTheme(preference)
    }
  })

  it('首次 F2 同步打开设置，关闭后再次打开保留所选分类', () => {
    const { container } = render(<SettingsHost role="admin" />)
    expect(container.firstChild).toBeNull()
    fireEvent.keyDown(window, { key: 'F2' })
    expect(useUiStore.getState().overlay?.kind).toBe('settings')
    fireEvent.click(tab('外观与显示'))
    fireEvent.keyDown(window, { key: 'Escape' })
    expect(container.firstChild).toBeNull()
    fireEvent.keyDown(window, { key: 'F2' })
    expect(tab('外观与显示')).toHaveAttribute('aria-selected', 'true')
  })

  it('F2 在输入框聚焦时忽略；带修饰键忽略', () => {
    render(<SettingsHost role="admin" />)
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

  it('通用设置独立加载，切换到 Agent 后按需读取其权限设置', async () => {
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
    expect(screen.queryByText('Host 配置（只读）')).toBeNull()
    expect(screen.queryByText('extra_ui_key')).toBeNull()
    expect(screen.queryByText('提问超时')).toBeNull()
    expect(screen.queryByText('忙时处理')).toBeNull()
    expect(screen.queryByText('工具调用密度')).toBeNull()
  })

  it('通用外观偏好独立于 Agent 的原生显示配置', async () => {
    await openAt('外观与显示')
    expect(screen.getByTitle('lite_replay')).toBeInTheDocument()
    expect(screen.queryByTitle('page_flip_on_send')).toBeNull()
    expect(transport.providers.grok.settings).not.toHaveBeenCalled()
    fireEvent.click(tab('Agent 设置'))
    expect(await screen.findByTitle('permission_mode')).toBeInTheDocument()
    expect(screen.queryByTitle('lite_replay')).toBeNull()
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

  it('私有命令授权不引入原生设置操作入口', async () => {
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

  it('切换默认权限时同时更新当前会话，重复选择不会写入', async () => {
    await openAt('Agent 设置')
    const select = await screen.findByRole('combobox', { name: '权限默认' })
    expect(select).toHaveValue('ask')
    expect(select).toBeEnabled()
    fireEvent.change(select, { target: { value: 'ask' } })
    expect(transport.providers.grok.updateSettings).not.toHaveBeenCalled()
    fireEvent.change(select, { target: { value: 'auto' } })
    await waitFor(() => {
      expect(transport.providers.grok.updateSettings).toHaveBeenCalledWith({ permission_mode: 'auto' })
    })
    // applyLivePermission：setRuntimeMode + store 切 auto
    expect(transport.setRuntimeMode).toHaveBeenCalledWith('grok', 'sess-1', { permission: 'auto' })
    expect(useChatStore.getState().permissionMode).toBe('auto')
  })

  it('always-approve 使用协议约定的唯一拼法', async () => {
    vi.mocked(transport.setRuntimeMode).mockResolvedValueOnce({ permission: 'always-approve', plan: false, options: [] })
    await openAt('Agent 设置')
    const select = await screen.findByRole('combobox', { name: '权限默认' })
    fireEvent.change(select, { target: { value: 'always-approve' } })
    await waitFor(() => {
      expect(useChatStore.getState().permissionMode).toBe('always-approve')
    })
    expect(transport.setRuntimeMode).toHaveBeenCalledExactlyOnceWith('grok', 'sess-1', { permission: 'always-approve' })
  })

  it('always-approve 失败 → 错误 toast', async () => {
    vi.mocked(transport.setRuntimeMode).mockRejectedValue(new Error('boom'))
    await openAt('Agent 设置')
    const select = await screen.findByRole('combobox', { name: '权限默认' })
    fireEvent.change(select, { target: { value: 'always-approve' } })
    await waitFor(() => {
      expect(useToastStore.getState().toasts.length).toBe(1)
    })
    expect(useToastStore.getState().toasts[0].text).toContain('未能切到 always-approve')
    expect(permissionOf(useChatStore.getState())).toBe('ask')
  })

  it('bool 行切换 patch 并写入 settings 缓存', async () => {
    await openAt('Agent 设置')
    await waitFor(() => expect(screen.getByTitle('remember_tool_approvals')).not.toBeNull())
    const toggle = screen.getByRole('switch', { name: /审批条显示/ })
    expect(toggle).toBeChecked()
    fireEvent.click(toggle)
    await waitFor(() => {
      expect(transport.providers.grok.updateSettings).toHaveBeenCalledWith({ remember_tool_approvals: false })
    })
    await waitFor(() => expect(toggle).not.toBeChecked())
  })

  it('updateSettings 失败 → toast', async () => {
    vi.mocked(transport.providers.grok.updateSettings).mockRejectedValue(new Error('patch failed'))
    await openAt('Agent 设置')
    await waitFor(() => expect(screen.getByTitle('remember_tool_approvals')).not.toBeNull())
    fireEvent.click(screen.getByRole('switch', { name: /审批条显示/ }))
    await waitFor(() => {
      expect(useToastStore.getState().toasts[0]?.text).toBe('patch failed')
    })
  })

  it('通用设置修改所有 Agent 的跟进偏好、工具密度和翻页', async () => {
    await openAt('通用设置')
    expect(screen.queryByText('审批默认选项')).toBeNull()
    fireEvent.click(screen.getByRole('radio', { name: '引导' }))
    expect(queueAccess(useChatStore.getState()).preference).toBe('steer')
    fireEvent.change(screen.getByRole('combobox', { name: '工具调用密度' }), { target: { value: 'detailed' } })
    fireEvent.click(screen.getByRole('switch', { name: '发送后翻页' }))
    expect(usePins.getState().fePrefs).toMatchObject({ toolDensityRank: 0, pageFlipOnSend: false })
    expect(transport.providers.grok.updateSettings).not.toHaveBeenCalled()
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

  it.each([
    ['entryFadeIn', '新出现的滚动区块是否播放半透明淡入'],
    ['streamTextSmooth', '流式思考和回答的新增文字是否半透明淡入'],
    ['uiMotion', '条目展开/收起与弹窗打开时是否播放过渡动画'],
  ] as const)('外观与显示：关闭 %s 写入 FE 偏好', async (key, name) => {
    await openAt('外观与显示')
    const toggle = screen.getByRole('switch', { name })
    expect(toggle).toBeChecked()
    fireEvent.click(toggle)
    expect(usePins.getState().fePrefs[key]).toBe(false)
    expect(toggle).not.toBeChecked()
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
    fireEvent.click(screen.getByRole('button', { name: '返回应用' }))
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
    const toggle = screen.getByRole('switch', { name: /自动将其设为待办/ })
    expect(toggle).not.toBeChecked()
    fireEvent.click(toggle)
    expect(toggle).toBeChecked()
    expect(usePins.getState().fePrefs.autoTodoNewSession).toBe(true)
    fireEvent.click(toggle)
    expect(toggle).not.toBeChecked()
    expect(usePins.getState().fePrefs.autoTodoNewSession).toBe(false)
  })

  it('Grok Build：审批默认项切换后持久化', async () => {
    await openAt('Agent 设置')
    const select = await screen.findByRole('combobox', { name: '审批默认选项' })
    expect(select).toHaveValue('always_allow_all_sessions')
    expect(loadDefaultSelectedPermission()).toBe('always_allow_all_sessions')
    fireEvent.change(select, { target: { value: 'reject' } })
    expect(select).toHaveValue('reject')
    expect(loadDefaultSelectedPermission()).toBe('reject')
    expect(within(select).getByRole('option', { name: '始终允许本命令' })).toHaveValue('allow_command_always')
    expect(within(select).getByRole('option', { name: '仅允许一次' })).toHaveValue('allow_once')
  })

  it('通用提问超时支持回车提交、范围校验和关闭后恢复', async () => {
    await openAt('通用设置')
    const input = screen.getByRole('spinbutton', { name: '超时秒数' })
    expect(input).toHaveValue(1800)
    fireEvent.change(input, { target: { value: '60' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(usePins.getState().fePrefs.questionTimeoutSecs).toBe(60)
    fireEvent.change(input, { target: { value: '86401' } })
    fireEvent.blur(input)
    expect(input).toHaveValue(60)
    const toggle = screen.getByRole('switch', { name: '提问超时' })
    fireEvent.click(toggle)
    expect(input).toBeDisabled()
    expect(usePins.getState().fePrefs.questionTimeoutEnabled).toBe(false)
    fireEvent.click(toggle)
    expect(input).toHaveValue(60)
  })

  it('侧栏版本号接的是构建期注入的 __APP_VERSION__', async () => {
    openModal()
    render(<SettingsModal />)
    await waitFor(() => expect(screen.getByRole('dialog')).not.toBeNull())
    // vitest.config 把 __APP_VERSION__ 注入为 'test'，这条断言钉住徽标读的
    // 是这个构建期常量——换成运行期数据源（如 host 上报）就会红。vite 侧
    // 的取值口径（APP_VERSION ?? package.json）由构建产物校验覆盖。
    expect(screen.getByText('Capri vtest')).toBeInTheDocument()
  })

  it('hub 模式在版本徽标里追加 Hub 版本；local 模式不请求', async () => {
    vi.mocked(transport.prefsOrigin).mockReturnValue('https://hub.example')
    vi.mocked(transport.hubInfo).mockResolvedValue({ service: 'capri-hub', version: 'v0.5.0' })
    openModal()
    render(<SettingsModal />)
    await waitFor(() => expect(screen.getByText('Capri vtest · Hub v0.5.0')).toBeInTheDocument())
    expect(transport.hubInfo).toHaveBeenCalledTimes(1)
  })

  it('local 模式没有 hub：不请求 /api/info，只显示 FE 版本', async () => {
    openModal()
    render(<SettingsModal />)
    await waitFor(() => expect(screen.getByRole('dialog')).not.toBeNull())
    expect(transport.hubInfo).not.toHaveBeenCalled()
    expect(screen.getByText('Capri vtest')).toBeInTheDocument()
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
  'grok.mode': true, permissions: true, sessionModes: true, 'grok.settings': true, 'grok.settings.manage': true,
  'grok.models': true, 'grok.models.manage': true, followUp: true, nativeFollowUpPreference: true,
})

describe('Agent settings scope', () => {
  it('通用设置可在 Hub 开关上次选择，无需加载各 Agent 的目录', async () => {
    vi.mocked(transport.prefsOrigin).mockReturnValue('https://hub.test')
    useChatStore.setState({ mode: 'hub', ...connectedRuntime('pi', modelCaps) })
    await openAt('通用设置')
    const toggle = screen.getByRole('switch', { name: '新对话沿用上次选择' })
    expect(toggle).toBeChecked()
    for (const enabled of [false, true]) {
      settingsMock.putPrefs.mockClear()
      await act(async () => { fireEvent.click(toggle) })
      expect(toggle).toHaveAttribute('aria-checked', String(enabled))
      const entries = settingsMock.putPrefs.mock.calls[0][0].entries!
      expect(entries[reuseLastSelectionKey].v).toBe(String(enabled))
    }
    expect(transport.runtimeModels).not.toHaveBeenCalled()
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
    const select = await screen.findByRole('combobox', { name: '权限默认' })
    fireEvent.change(select, { target: { value: 'auto' } })
    await waitFor(() => expect(select).toHaveValue('auto'))
    expect(transport.providers.grok.updateSettings).toHaveBeenCalledExactlyOnceWith({ permission_mode: 'auto' })
    expect(transport.setRuntimeMode).not.toHaveBeenCalled()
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
    const select = await screen.findByRole('combobox', { name: '权限默认' })
    fireEvent.change(select, { target: { value: 'auto' } })
    act(() => useChatStore.setState({ selectedHostId: 'other' }))
    applyUiSettings({ sentinel: true })
    await act(async () => finish({ ui: { ...uiData, permission_mode: 'auto' } }))
    expect(transport.setRuntimeMode).not.toHaveBeenCalled()
    expect(uiSettings()).toEqual({ sentinel: true })
    expect(screen.queryByRole('tab', { name: 'Agent 设置' })).toBeNull()
    expect(tab('通用设置')).toHaveAttribute('aria-selected', 'true')
  })

  it('只读 catalog.settings 展示分组与开启/关闭标签', async () => {
    const agy = runtimeInfo('agy', { 'catalog.settings': true })
    const catalogRead = vi.fn().mockResolvedValue({
      readonly: true,
      source: '~/.gemini/config/config.json',
      sections: [{ title: '权限与沙箱', items: [{ key: 'enableTerminalSandbox', label: '终端沙箱', value: true }] }],
    })
    Object.assign(transport.providers, { catalog: { settingsRead: catalogRead } })
    useChatStore.setState({ runtimes: [agy], runtimeChoice: 'agy', sessionId: undefined })
    await openAt('Agent 设置')
    await waitFor(() => expect(screen.getByText('~/.gemini/config/config.json')).toBeTruthy())
    expect(screen.getByText('只读')).toBeTruthy()
    expect(screen.getByText('终端沙箱')).toBeTruthy()
    expect(screen.getByText('开启')).toBeTruthy()
  })
})
