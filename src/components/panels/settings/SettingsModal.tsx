import '../../../theme/codex-settings.css'
import { usePane } from '../../../hooks/usePane'
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { ArrowLeft, Bell, Bot, Search, Server, Settings, Sun, UserRound, Users } from 'lucide-react'
import { useActiveTheme, useThemeStore } from '../../../store/theme'
import { THEMES } from '../../../theme/palettes'
import { acquireDarkStatusBar } from '../../../theme/tokens'
import { runtimeStatusFor } from '../../../store/chat/refreshRuntimes'
import { useFePrefs } from '../../../store/historyPins'
import { THOUGHT_LINES_MAX, THOUGHT_LINES_MIN } from '../../../scrollback/thoughtText'
import { ChoiceTabs, SettingRow, SettingsGroup, ToggleTabs, settingSelectClass } from './SettingsRows'
import { GeneralSettings } from './GeneralSettings'
import { AgentSettings } from './AgentSettings'
import { GuestTokensPanel } from '../host/GuestTokensPanel'
import { HostSettingsPage } from '../host/HostSettingsPage'
import { UsersPanel } from './UsersPanel'
import { AccountPanel } from './AccountPanel'
import { NotificationsPanel } from './NotificationsPanel'

type CategoryKey = 'general' | 'display' | 'agent' | 'capri' | 'notify' | 'account' | 'share'

type Category = {
  key: CategoryKey
  /** 桌面端左栏按钮文案（同时是右侧面板标题）。 */
  label: string
  /** 移动端顶部 Tab 标签（精炼短文案，占满一屏无需横向滑动）。 */
  shortLabel: string
}

const categoryDetails = {
  general: {
    icon: Settings,
    description: '设置新对话是否沿用上次选择的权限和模型，以及会话行为与工具显示',
    keywords: '会话行为 新对话自动待办 新对话默认值 沿用上次选择 默认模型 思考强度 推理强度 默认权限 提问超时 超时秒数 忙时处理 排队 引导 工具调用密度 发送后翻页 移动端 手机 实例切换 分屏 悬浮按钮 悬浮球',
  },
  display: {
    icon: Sun,
    description: '调整主题、侧边栏和对话的显示方式',
    keywords: '界面主题 深色模式 浅色模式 Dark Mode 侧边栏 目录分组名 全路径 滚动区与动画 工具 新块预览停留 新块淡入 出字平滑 展开/弹窗动画 思考活动区行数 精简回放',
  },
  agent: {
    icon: Bot,
    description: '选择 Agent 并配置它的默认行为',
    keywords: '自定义模型 权限默认 记住工具审批 审批默认选项',
  },
  capri: {
    icon: Server,
    description: '配置当前设备的 Host 服务、网络和运行时',
    keywords: '本机服务 主机 端口 局域网 钥匙 Hub 中继连接 配对 出网代理 Agent 运行时 可执行文件 系统偏好 登录 启动 休眠',
  },
  notify: {
    icon: Bell,
    description: '配置当前账号的 ntfy 移动端推送通知',
    keywords: '推送 通知 ntfy 手机 提醒 审批 完成 错误 后台任务 topic token',
  },
  account: {
    icon: UserRound,
    description: '查看访问身份和管理令牌',
    keywords: '账户 用户 身份 令牌 token',
  },
  share: {
    icon: Users,
    description: '管理用户和访客的会话访问权限',
    keywords: '用户 访客 权限 链接 令牌 token',
  },
}

/** 工具结束后、并入折叠组前的停留时长选项（ms）。 */
const GROUP_HOLD_CHOICES = [0, 200, 500, 800, 1000, 1500, 2000, 3000, 5000]

/** 侧栏目录分组名的两种显示方式（FE 偏好）。 */
const WORKSPACE_GROUP_NAME_CHOICES: { id: 'short' | 'full'; label: string }[] = [
  { id: 'short', label: '短名' },
  { id: 'full', label: '全路径' },
]

/** Browser and host preferences are available independently of native settings. */
export function SettingsModal({ role = 'admin' }: { role?: 'admin' | 'user' }) {
  const { paneScope, surface, transport, useChatStore, useUiStore } = usePane()
  const { applyRuntimeStatus } = runtimeStatusFor(paneScope)
  const [query, setQuery] = useState('')
  const mode = useChatStore((s) => s.mode)
  const hostId = useChatStore((s) => s.selectedHostId)
  const open = useUiStore((s) => s.overlay?.kind === 'settings')
  const close = useUiStore((s) => s.closeOverlay)
  const runtimes = useChatStore(s => {
    if (!open || s.guestIdentity || (s.conn !== 'ready' && s.conn !== 'busy')) return
    if (!s.hostId || s.runtimeHost !== s.hostId || (s.selectedHostId && s.selectedHostId !== s.hostId)) return
    return s.runtimes
  })
  const [agentId, setAgentId] = useState<string>()
  const [hubVersion, setHubVersion] = useState<string>()
  const [active, setActive] = useState<CategoryKey>('general')
  const [keepCapriMounted, setKeepCapriMounted] = useState(false)
  const panelRef = useRef<HTMLDivElement>(null)
  const navRef = useRef<HTMLElement>(null)

  useEffect(() => {
    if (!open) return
    return acquireDarkStatusBar()
  }, [open])

  useEffect(() => {
    if (!open || !transport.prefsOrigin()) {
      setHubVersion(undefined)
      return
    }
    let alive = true
    void transport
      .hubInfo()
      .then((info) => {
        if (alive) setHubVersion(info.version)
      })
      .catch(() => {
        if (alive) setHubVersion(undefined)
      })
    return () => {
      alive = false
    }
  }, [transport, open])

  useEffect(() => {
    if (!open) {
      setQuery('')
      setKeepCapriMounted(false)
      return
    }
    const onKey = (e: KeyboardEvent) => {
      if (!surface.ownsKeys(e)) return
      if (e.key === 'Escape' && !e.isComposing) {
        if (surface.query('dialog.gn-confirm[open]')) return
        if (e.target instanceof HTMLInputElement && e.target.type === 'search' && e.target.value) {
          e.preventDefault()
          e.stopPropagation()
          setQuery('')
          return
        }
        e.preventDefault()
        e.stopPropagation()
        close()
      }
    }
    window.addEventListener('keydown', onKey, true)
    panelRef.current?.focus()
    return () => window.removeEventListener('keydown', onKey, true)
  }, [surface, open, close])

  if (!open) return null

  const agents = runtimes?.filter(item => item.available) ?? []
  const cats: Category[] = [
    { key: 'general', label: '通用设置', shortLabel: '通用' },
    { key: 'display', label: '外观与显示', shortLabel: '外观' },
  ]
  if (agents.length) cats.push({ key: 'agent', label: 'Agent 设置', shortLabel: 'Agent' })
  cats.push({ key: 'capri', label: 'Capri 设置', shortLabel: 'Capri' })
  if (mode === 'hub') cats.push({ key: 'notify', label: '推送通知', shortLabel: '通知' })
  cats.push(role === 'admin'
    ? { key: 'share', label: '访问与分享', shortLabel: '分享' }
    : { key: 'account', label: '账号', shortLabel: '账号' })

  // 分类按数据动态增减；选中项找不到时落回首项。
  const current: Category = cats.find((c) => c.key === active) ?? cats[0]

  const filter = query.trim().toLowerCase()
  const predictionAgent = agents.find(agent => agent.capabilities.inputPrediction === true)
  const matchesPrediction = filter !== '' && predictionAgent != null &&
    `${predictionAgent.name || predictionAgent.id}输入预测`.toLowerCase().includes(filter.replaceAll(' ', ''))
  const visibleCats = cats.filter(({ key, label }) => {
    const details = categoryDetails[key]
    if (key === 'agent' && matchesPrediction) return true
    if (key === 'display' && THEMES.some(theme => theme.name.toLowerCase().includes(filter))) return true
    return [label, details.description, details.keywords].some(text => text.toLowerCase().includes(filter))
  })
  const activate = (key: CategoryKey) => {
    if (key === 'agent' && matchesPrediction && predictionAgent) setAgentId(predictionAgent.id)
    if (active === 'capri') setKeepCapriMounted(true)
    setActive(key)
  }
  const selectCategory = (key: CategoryKey) => {
    activate(key)
    setQuery('')
  }

  // 左栏 ↑↓（窄屏折成横条时 ←→）在分类间移动选中与焦点。
  const onNavKeyDown = (e: ReactKeyboardEvent) => {
    if (!NAV_MOVE_KEYS.has(e.key)) return
    const i = visibleCats.findIndex((c) => c.key === (e.target as HTMLElement).dataset.cat)
    if (i === -1) return
    const last = visibleCats.length - 1
    const step =
      e.key === 'ArrowDown' || e.key === 'ArrowRight'
        ? 1
        : e.key === 'ArrowUp' || e.key === 'ArrowLeft'
          ? -1
          : e.key === 'Home'
            ? -i
            : last - i
    const next = visibleCats[Math.min(last, Math.max(0, i + step))]
    e.preventDefault()
    e.stopPropagation()
    activate(next.key)
    navRef.current
      ?.querySelector<HTMLButtonElement>(`[data-cat="${next.key}"]`)
      ?.focus()
  }

  const pane = () => {
    switch (current.key) {
      case 'general':
        return <GeneralSettings />
      case 'display':
        return <DisplaySettings />
      case 'agent':
        return <AgentSettings agents={agents} selectedId={agentId} onSelect={setAgentId} />
      case 'notify':
        return <NotificationsPanel />
      case 'account':
        return <AccountPanel />
      case 'share':
        if (mode === 'local') {
          return (
            <SettingsGroup title="本机直连">
              <p className="py-4 text-sm text-gn-muted">连接 Hub 后，可在这里管理用户并创建访客分享链接。</p>
            </SettingsGroup>
          )
        }
        return (
          <div className="gn-sharing">
            <UsersPanel />
            <GuestTokensPanel />
          </div>
        )
    }
  }

  return (
    <div
      className="gn-settings-overlay fixed inset-0 z-50 flex items-stretch justify-center gn-modal-dim"
      role="dialog"
      aria-modal="true"
      aria-label="设置"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className="gn-settings-panel gn-modal-panel flex h-full w-full max-h-none flex-col overflow-hidden pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]"
      >
        <div className="gn-settings-layout flex min-h-0 min-w-0 flex-1 flex-col sm:flex-row">
          <div className="gn-settings-sidebar">
            <button type="button" className="gn-settings-back" onClick={() => close()} title="返回应用 (Esc)">
              <ArrowLeft size={17} aria-hidden />返回应用
            </button>
            <label className="gn-settings-search">
              <Search size={16} aria-hidden />
              <input
                type="search"
                aria-label="搜索设置分类"
                placeholder="搜索设置"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.nativeEvent.isComposing || !visibleCats.length) return
                  if (event.key === 'Enter') selectCategory(visibleCats[0].key)
                  if (event.key === 'ArrowDown' || event.key === 'Enter') {
                    event.preventDefault()
                    navRef.current?.querySelector<HTMLButtonElement>('[role="tab"]')?.focus()
                  }
                }}
              />
            </label>
            {visibleCats.length === 0 && <p role="status" className="px-2 text-sm text-gn-muted">未找到相关设置</p>}
            <nav
              ref={navRef}
              role="tablist"
              aria-label="设置分类"
              onKeyDown={onNavKeyDown}
              className="gn-no-scrollbar shrink-0 overflow-x-auto sm:overflow-x-hidden sm:overflow-y-auto"
            >
              <div className="flex w-full gap-1 sm:min-w-0 sm:flex-col sm:gap-0.5">
                {visibleCats.map((c) => {
                  const Icon = categoryDetails[c.key].icon
                  const on = c.key === current.key
                  return (
                    <button
                      key={c.key}
                      type="button"
                      role="tab"
                      data-cat={c.key}
                      aria-label={c.label}
                      aria-selected={on}
                      onClick={() => selectCategory(c.key)}
                      className="min-w-0 flex-1 justify-center truncate text-center transition-colors sm:w-full sm:flex-none sm:justify-start sm:text-left"
                      title={c.label}
                    >
                      <Icon size={16} aria-hidden className="hidden sm:block" />
                      <span className="sm:hidden">{c.shortLabel}</span>
                      <span className="hidden sm:inline">{c.label}</span>
                    </button>
                  )
                })}
              </div>
            </nav>
            <div className="gn-settings-version">Capri v{__APP_VERSION__}{hubVersion && ` · Hub ${hubVersion}`}</div>
          </div>

          {/* 切换分类时保留尚未保存的设备配置，关闭设置或切换设备时丢弃。 */}
          {(keepCapriMounted || current.key === 'capri') && (
            <div
              role="tabpanel"
              aria-label="Capri 设置"
              hidden={current.key !== 'capri'}
              className="gn-capri-pane min-h-0 min-w-0 flex-1 overflow-hidden"
            >
              <HostSettingsPage
                key={hostId}
                embedded={{ hostId: hostId ?? null, active: current.key === 'capri', onRuntimeStatus: applyRuntimeStatus }}
              />
            </div>
          )}
          {current.key !== 'capri' && (
            <div
              key={current.key}
              role="tabpanel"
              aria-label={current.label}
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain touch-pan-y"
            >
              <div className="gn-settings-content">
                <header>
                  <h1>{current.label}</h1>
                  <p>{categoryDetails[current.key].description}</p>
                </header>
                {pane()}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  )
}

const NAV_MOVE_KEYS = new Set([
  'ArrowDown',
  'ArrowUp',
  'ArrowRight',
  'ArrowLeft',
  'Home',
  'End',
])

function DisplaySettings() {
  const { family, polarity } = useActiveTheme()
  const toggleDarkMode = useThemeStore(s => s.toggleDarkMode)
  const setTheme = useThemeStore((s) => s.setTheme)
  const workspaceFullPath = useFePrefs((s) => s.fePrefs.workspaceFullPath)
  const entryFadeIn = useFePrefs((s) => s.fePrefs.entryFadeIn)
  const streamTextSmooth = useFePrefs((s) => s.fePrefs.streamTextSmooth)
  const uiMotion = useFePrefs((s) => s.fePrefs.uiMotion) !== false
  const thoughtLines = useFePrefs((s) => s.fePrefs.thoughtLines)
  const groupHoldMs = useFePrefs((s) => s.fePrefs.groupHoldMs)
  const liteReplay = useFePrefs((s) => s.fePrefs.liteReplay)
  const setFePrefs = useFePrefs((s) => s.setFePrefs)
  return (
    <section>
      <SettingsGroup title="主题">
        <SettingRow label="界面主题" hint="保存在当前浏览器，切换后立即生效。">
          <select
            className={settingSelectClass}
            aria-label="界面主题"
            value={family.id}
            onChange={(event) => {
              const theme = THEMES.find((item) => item.id === event.target.value)
              if (theme) setTheme(theme[polarity])
            }}
          >
            {THEMES.map((theme) => <option key={theme.id} value={theme.id}>{theme.name}</option>)}
          </select>
        </SettingRow>
        <SettingRow label="深色模式">
          <ToggleTabs title="深色模式" on={polarity === 'dark'} onClick={toggleDarkMode} />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup title="侧边栏">
        <SettingRow
          label="目录分组名"
          code="workspace_full_path"
          hint="短名显示父目录和目录名，全路径显示完整的工作目录。"
          stackOnMobile
        >
          <ChoiceTabs
            ariaLabel="目录分组名"
            choices={WORKSPACE_GROUP_NAME_CHOICES}
            value={workspaceFullPath ? 'full' : 'short'}
            onPick={(id) => setFePrefs({ workspaceFullPath: id === 'full' })}
          />
        </SettingRow>
      </SettingsGroup>
      <SettingsGroup title="滚动区与动画">
        <SettingRow
          label="新块预览停留"
          code="group_hold_ms"
          hint="工具运行结束后，预览会停留多久再折叠。设为 0 可关闭预览。"
        >
          <select
            aria-label="新块预览停留时长"
            value={groupHoldMs}
            onChange={(e) => setFePrefs({ groupHoldMs: Number(e.target.value) })}
            className={settingSelectClass}
          >
            {GROUP_HOLD_CHOICES.includes(groupHoldMs) ? null : (
              <option value={groupHoldMs}>{groupHoldMs} ms</option>
            )}
            {GROUP_HOLD_CHOICES.map((ms) => (
              <option key={ms} value={ms}>
                {ms === 0 ? '0 ms（不预览）' : `${ms} ms`}
              </option>
            ))}
          </select>
        </SettingRow>
        <SettingRow
          label="新块淡入"
          code="entry_fade_in"
          hint="新消息和工具调用出现时逐渐淡入。"
        >
          <ToggleTabs
            on={entryFadeIn}
            title="新出现的滚动区块是否播放半透明淡入"
            onClick={() => setFePrefs({ entryFadeIn: !entryFadeIn })}
          />
        </SettingRow>
        <SettingRow
          label="出字平滑"
          code="stream_text_smooth"
          hint="让思考过程和回答中的新文字逐渐显示。"
        >
          <ToggleTabs
            on={streamTextSmooth}
            title="流式思考和回答的新增文字是否半透明淡入"
            onClick={() => setFePrefs({ streamTextSmooth: !streamTextSmooth })}
          />
        </SettingRow>
        <SettingRow
          label="展开/弹窗动画"
          code="ui_motion"
          hint="展开或收起内容、打开弹窗时播放过渡动画。"
        >
          <ToggleTabs
            on={uiMotion}
            title="条目展开/收起与弹窗打开时是否播放过渡动画"
            onClick={() => setFePrefs({ uiMotion: !uiMotion })}
          />
        </SettingRow>
        <SettingRow
          label="思考活动区行数"
          code="thought_lines"
          hint={`流式思考正文可见的行数（${THOUGHT_LINES_MIN}–${THOUGHT_LINES_MAX}）；超出时最新一行在底部滚动。`}
        >
          <select
            aria-label="思考活动区显示行数"
            value={thoughtLines}
            onChange={(e) => setFePrefs({ thoughtLines: Number(e.target.value) })}
            className={settingSelectClass}
          >
            {Array.from(
              { length: THOUGHT_LINES_MAX - THOUGHT_LINES_MIN + 1 },
              (_, i) => {
                const n = THOUGHT_LINES_MIN + i
                return (
                  <option key={n} value={n}>
                    {n} 行
                  </option>
                )
              },
            )}
          </select>
        </SettingRow>
        <SettingRow
          label="精简回放"
          code="lite_replay"
          hint="先加载对话和工具摘要，展开时再补全正文。"
        >
          <ToggleTabs
            on={liteReplay}
            title="精简回放"
            onClick={() => setFePrefs({ liteReplay: !liteReplay })}
          />
        </SettingRow>
      </SettingsGroup>
    </section>
  )
}
