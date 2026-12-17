import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { ArrowLeft, Bot, ChevronRight, Search, Settings, Sun, UserRound, Users, X } from 'lucide-react'
import { THEMES, useCodexTheme, useThemeStore } from '../../../store/theme'
import { transport } from '../../../api/client'
import { useChatStore } from '../../../store/chat'
import { useUiStore } from '../../../store/ui'
import { historyViaHubRelay, useFePrefs, useLiteReplay } from '../../../store/historyPins'
import { THOUGHT_LINES_MAX, THOUGHT_LINES_MIN } from '../../../scrollback/thoughtText'
import { ChoiceTabs, SettingRow, SettingsGroup, ToggleTabs, settingSelectClass } from './SettingsRows'
import { AgentSettings } from './AgentSettings'
import { GuestTokensPanel } from '../host/GuestTokensPanel'
import { UsersPanel } from './UsersPanel'
import { AccountPanel } from './AccountPanel'
import {
  loadDefaultSelectedPermission,
  saveDefaultSelectedPermission,
  type DefaultSelectedPermission,
} from '../../../lib/defaultSelectedPermission'

type CategoryKey = 'general' | 'display' | 'agent' | 'account' | 'share'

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
    description: '设置新对话的行为和审批偏好',
    keywords: '会话行为 新对话自动待办 审批默认选项',
  },
  display: {
    icon: Sun,
    description: '调整主题、侧边栏和对话的显示方式',
    keywords: '界面主题 侧边栏 目录分组名 全路径 滚动区与动画 工具 新块预览停留 新块淡入 出字平滑 展开/弹窗动画 思考活动区行数 精简回放',
  },
  agent: {
    icon: Bot,
    description: '选择 Agent 并配置它的默认行为',
    keywords: '默认模型 权限默认 记住工具审批 提问超时 超时秒数 忙时处理 排队 引导 推理强度 上下文窗口 工具调用密度 发送后翻页',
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

/** 审批弹窗默认选中行四选一（canonical 与 TUI 一致；顺序对齐设置面板与
 *  审批弹窗的渲染顺序 YOLO → allow-always → allow-once → reject）。 */
const DEFAULT_SELECTED_PERMISSION_UI: {
  id: DefaultSelectedPermission
  label: string
}[] = [
  { id: 'always_allow_all_sessions', label: '始终允许（所有会话）' },
  { id: 'allow_command_always', label: '始终允许本命令' },
  { id: 'allow_once', label: '仅允许一次' },
  { id: 'reject', label: '拒绝' },
]

/** 侧栏目录分组名的两种显示方式（FE 偏好）。 */
const WORKSPACE_GROUP_NAME_CHOICES: { id: 'short' | 'full'; label: string }[] = [
  { id: 'short', label: '短名' },
  { id: 'full', label: '全路径' },
]

/** Browser and host preferences are available independently of native settings. */
export function SettingsModal({ role = 'admin' }: { role?: 'admin' | 'user' }) {
  const codex = useCodexTheme()
  const [query, setQuery] = useState('')
  const mode = useChatStore((s) => s.mode)
  const open = useUiStore((s) => s.overlay?.kind === 'settings')
  const openSettings = useUiStore((s) => s.openOverlay)
  const close = useUiStore((s) => s.closeOverlay)
  const runtimes = useChatStore(s => {
    if (!open || s.guestIdentity || (s.conn !== 'ready' && s.conn !== 'busy')) return
    if (!s.hostId || s.runtimeHost !== s.hostId || (s.selectedHostId && s.selectedHostId !== s.hostId)) return
    return s.runtimes
  })
  const [agentId, setAgentId] = useState<string>()
  const [hubVersion, setHubVersion] = useState<string>()
  const [active, setActive] = useState<CategoryKey>('general')
  const panelRef = useRef<HTMLDivElement>(null)
  const navRef = useRef<HTMLElement>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (useChatStore.getState().guestIdentity || e.key !== 'F2' || e.metaKey || e.ctrlKey || e.altKey) return
      const target = e.target as HTMLElement | null
      const inField =
        !!target &&
        (target.tagName === 'TEXTAREA' ||
          target.tagName === 'INPUT' ||
          target.isContentEditable)
      if (inField) return
      e.preventDefault()
      openSettings({ kind: 'settings' })
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [openSettings])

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
  }, [open])

  useEffect(() => {
    if (!open) {
      setQuery('')
      return
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.isComposing) {
        if (document.querySelector('dialog.gn-confirm[open]')) return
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
  }, [open, close])

  if (!open) return null

  const agents = runtimes?.filter(item => item.available) ?? []
  const cats: Category[] = [
    { key: 'general', label: '通用设置', shortLabel: '通用' },
    { key: 'display', label: '外观与显示', shortLabel: '外观' },
  ]
  if (agents.length) cats.push({ key: 'agent', label: 'Agent 设置', shortLabel: 'Agent' })
  cats.push(role === 'admin'
    ? { key: 'share', label: '访问与分享', shortLabel: '分享' }
    : { key: 'account', label: '账号', shortLabel: '账号' })

  // 分类按数据动态增减；选中项找不到时落回首项。
  const current: Category = cats.find((c) => c.key === active) ?? cats[0]

  const filter = codex ? query.trim().toLowerCase() : ''
  const visibleCats = cats.filter(({ key, label }) => {
    const details = categoryDetails[key]
    if (key === 'display' && THEMES.some(theme => theme.name.toLowerCase().includes(filter))) return true
    return [label, details.description, details.keywords].some(text => text.toLowerCase().includes(filter))
  })
  const selectCategory = (key: CategoryKey) => {
    setActive(key)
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
    setActive(next.key)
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
      case 'account':
        return <AccountPanel />
      case 'share':
        if (codex && mode === 'local') {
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
      className="gn-settings-overlay fixed inset-0 z-50 flex items-stretch justify-center gn-modal-dim sm:items-start sm:p-4"
      role="dialog"
      aria-modal="true"
      aria-label="settings"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <div
        ref={panelRef}
        tabIndex={-1}
        className="gn-settings-panel gn-modal-panel flex h-full w-full max-h-none flex-col overflow-hidden pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] sm:mt-8 sm:mb-4 sm:h-auto sm:max-h-[80vh] sm:max-w-[860px] sm:pt-0"
      >
        {!codex && (
          <header className="gn-modal-header">
            <span className="text-[15px] font-bold text-gn-fg sm:text-[13px]">
              <span className="sm:hidden">设置</span>
              <span className="hidden sm:inline">settings</span>
            </span>
            <ChevronRight
              size={12}
              className="hidden shrink-0 text-gn-gutter sm:block"
              aria-hidden
            />
            <span className="hidden truncate text-[12px] text-gn-fg2 sm:inline">
              {current.label}
            </span>
            <div className="ml-auto flex min-w-0 items-center gap-2">
              <span
                className="inline-flex min-w-0 items-center gap-1 whitespace-nowrap font-mono text-[10.5px] text-gn-gutter"
                title={`FE v${__APP_VERSION__}${hubVersion ? ` · Hub ${hubVersion}` : ''}`}
              >
                <span className="hidden sm:inline">FE</span>
                <span>v{__APP_VERSION__}</span>
                {hubVersion ? (
                  <>
                    <span aria-hidden>·</span>
                    <span className="truncate">Hub {hubVersion}</span>
                  </>
                ) : null}
              </span>
              <button
                type="button"
                onClick={() => close()}
                className="inline-flex min-h-9 min-w-9 shrink-0 items-center justify-center rounded p-1 text-gn-muted transition-colors hover:bg-gn-bg-highlight hover:text-gn-fg sm:min-h-0 sm:min-w-0"
                aria-label="关闭"
                title="关闭 (Esc)"
              >
                <X size={16} className="sm:h-3.5 sm:w-3.5" aria-hidden />
              </button>
            </div>
          </header>
        )}

        {/* 顶栏之下：移动端为顶部 Tab 栏（等宽短标签 + 下划线选中，无需横向滑动），桌面端为左侧边栏。 */}
        <div className="gn-settings-layout flex min-h-0 min-w-0 flex-1 flex-col sm:flex-row">
          <div className="gn-settings-sidebar contents">
            {codex && (
              <>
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
              </>
            )}
            <nav
              ref={navRef}
              role="tablist"
              aria-label="设置分类"
              onKeyDown={onNavKeyDown}
              className="gn-no-scrollbar shrink-0 overflow-x-auto px-2 sm:w-[186px] sm:overflow-x-hidden sm:overflow-y-auto sm:border-r sm:border-gn-prompt-border/60 sm:bg-transparent sm:p-2"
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
                      className={`relative flex min-h-10 min-w-0 flex-1 items-center justify-center truncate px-1 text-center text-[12.5px] transition-colors focus:outline-none sm:min-h-0 sm:w-full sm:flex-none sm:justify-start sm:rounded sm:px-2 sm:py-1.5 sm:text-left sm:text-[12px] ${
                        on
                          ? 'font-medium text-gn-fg sm:bg-gn-bg-highlight'
                          : 'text-gn-muted hover:text-gn-fg2 sm:hover:bg-gn-bg-highlight/60'
                      }`}
                      title={c.label}
                    >
                      {codex && <Icon size={16} aria-hidden className="hidden sm:block" />}
                      <span className="sm:hidden">{c.shortLabel}</span>
                      <span className="hidden sm:inline">{c.label}</span>
                      <span
                        aria-hidden
                        className={`absolute inset-x-3 bottom-0 h-0.5 rounded-full transition-colors sm:hidden ${
                          on ? 'bg-gn-green' : 'bg-transparent'
                        }`}
                      />
                    </button>
                  )
                })}
              </div>
            </nav>
            {codex && <div className="gn-settings-version">Capri v{__APP_VERSION__}{hubVersion && ` · Hub ${hubVersion}`}</div>}
          </div>

          <div
            key={current.key}
            role="tabpanel"
            aria-label={current.label}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-3 touch-pan-y sm:pb-0"
          >
            <div className="gn-settings-content contents">
              {codex && (
                <header>
                  <h1>{current.label}</h1>
                  <p>{categoryDetails[current.key].description}</p>
                </header>
              )}
              {pane()}
            </div>
          </div>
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

function GeneralSettings() {
  const autoTodoNewSession = useFePrefs((s) => s.fePrefs.autoTodoNewSession)
  const setFePrefs = useFePrefs((s) => s.setFePrefs)
  const [defaultSelectedPermission, setDefaultSelectedPermission] = useState<DefaultSelectedPermission>(() => loadDefaultSelectedPermission())
  return (
    <section>
      <SettingsGroup title="会话行为">
        <SettingRow
          label="新对话自动待办"
          code="auto_todo_new_session"
          hint="自动将新建的对话加入待办列表。"
        >
          <ToggleTabs
            on={autoTodoNewSession}
            title="发起新对话时自动将其设为待办，改动即时生效"
            onClick={() => setFePrefs({ autoTodoNewSession: !autoTodoNewSession })}
          />
        </SettingRow>
        <SettingRow
          label="审批默认选项"
          code="default_selected_permission"
          hint="打开审批弹窗时，自动选中这一项。"
          stackOnMobile
        >
          <ChoiceTabs
            ariaLabel="审批默认选项"
            choices={DEFAULT_SELECTED_PERMISSION_UI}
            value={defaultSelectedPermission}
            onPick={(id) => {
              saveDefaultSelectedPermission(id)
              setDefaultSelectedPermission(id)
            }}
          />
        </SettingRow>
      </SettingsGroup>
    </section>
  )
}

/** 「外观与显示」分类：侧边栏分组名 + 转录/滚动显示。 */
function DisplaySettings() {
  const preference = useThemeStore((s) => s.preference)
  const setTheme = useThemeStore((s) => s.setTheme)
  const workspaceFullPath = useFePrefs((s) => s.fePrefs.workspaceFullPath)
  const entryFadeIn = useFePrefs((s) => s.fePrefs.entryFadeIn)
  const streamTextSmooth = useFePrefs((s) => s.fePrefs.streamTextSmooth)
  const uiMotion = useFePrefs((s) => s.fePrefs.uiMotion) !== false
  const thoughtLines = useFePrefs((s) => s.fePrefs.thoughtLines)
  const groupHoldMs = useFePrefs((s) => s.fePrefs.groupHoldMs)
  const liteReplay = useLiteReplay()
  const viaRelay = historyViaHubRelay()
  const setFePrefs = useFePrefs((s) => s.setFePrefs)
  return (
    <section>
      <SettingsGroup title="主题">
        <SettingRow label="界面主题" hint="保存在当前浏览器，切换后立即生效。">
          <select
            className={settingSelectClass}
            aria-label="界面主题"
            value={preference}
            onChange={(event) => {
              const theme = THEMES.find((item) => item.id === event.target.value)
              setTheme(theme?.id ?? 'auto')
            }}
          >
            <option value="auto">跟随系统</option>
            {THEMES.map((theme) => <option key={theme.id} value={theme.id}>{theme.name}</option>)}
          </select>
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
          hint="通过 Hub 连接时先加载精简时间线，再补全内容。直连时始终加载全文。"
        >
          <ToggleTabs
            on={liteReplay}
            disabled={!viaRelay}
            title={
              viaRelay
                ? '走 hub 中转时是否精简回放，改动即时生效'
                : '当前直连 Host，始终加载全文。'
            }
            onClick={() => setFePrefs({ liteReplay: !liteReplay })}
          />
        </SettingRow>
      </SettingsGroup>
    </section>
  )
}
