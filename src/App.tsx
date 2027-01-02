import { extensionScope } from './store/chat/extensions'
import { RuntimePanels } from './components/panels/RuntimePanels'
import { useMcpPanel } from './components/panels/useMcpPanel'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useChatStore } from './store/chat'
import { canRespond } from './store/chat/pending'
import { initUiNotifications } from './store/notifications'
import { useThemeStore } from './store/theme'
import { clearHubPreferences, useFePrefs } from './store/historyPins'
import { transport } from './api/client'
import { AccessTokenGate } from './components/shell/AccessTokenGate'
import { AppSkeleton } from './components/shell/AppSkeleton'
import { TopBar } from './components/shell/TopBar'
import { HostOverviewProvider } from './components/shell/HostSessions'
import { SplitWorkspace } from './components/shell/SplitWorkspace'
import { usePane } from './hooks/usePane'
import { HistorySidebar } from './components/session/HistorySidebar'
import { MessageFilesProvider } from './components/scrollback/MessageFiles'
import { Scrollback } from './components/scrollback/Scrollback'
import { upgradeMessage } from './api/hostProtocol'
import { Composer } from './components/composer/Composer'
import { SessionStatsBar } from './components/session/SessionStatsBar'
import { ApprovalStrip } from './components/approvals/ApprovalStrip'
import { PlanApproval } from './components/approvals/PlanApproval'
import { CancelPanel } from './components/approvals/CancelPanel'
import { QuestionModal } from './components/approvals/QuestionModal'
import { McpElicitCard } from './components/approvals/McpElicitCard'
import { FolderTrustCard } from './components/approvals/FolderTrustCard'
import { DiffReviewModal } from './components/approvals/DiffReviewModal'
import { SettingsHost } from './components/panels/settings/SettingsHost'
import { HostSettingsPage } from './components/panels/host/HostSettingsPage'
import { GitPanel } from './components/panels/git/GitPanel'
import { BlockViewer } from './components/shell/BlockViewer'
import { AppOverlays } from './components/shell/AppOverlays'
import { HostKeyHost } from './components/panels/host/HostKeyHost'
import { ToastStack } from './components/ui/ToastStack'
import { GuestTopBar } from './components/shell/GuestTopBar'
import { ShareGuestHost } from './components/panels/host/ShareGuestHost'
import { useScrollbackKeys } from './hooks/useScrollbackKeys'
import { setPromptAccount } from './store/chat/localPrompts'
import { usePromptQueue } from './store/promptQueue'
import { captureInitialDeepLink, consumeDeepLink, peekDeepLink } from './lib/deepLink'

function clearAccountView() {
  setPromptAccount('', null)
  useChatStore.setState(useChatStore.getInitialState(), true)
  usePromptQueue.getState().switchSession(undefined, true)
}

type AccessPhase = 'checking' | 'gate' | 'unreachable' | 'ready'

/**
 * 分享链接启动时的角色探测：
 * - admin   —— 管理员的 hub / 本机钥匙；
 * - guest   —— 访客令牌（只读壳 + 会话白名单）；
 */
type AccessRole = 'admin' | 'user' | 'guest'

/**
 * detectMode 去重缓存：React StrictMode 双挂载会让两个 effect 并发
 * 探测——先完成的 setConnectionMode 会 abortInflight 打断另一个探测的
 * /api/hosts，后者误判并覆盖 hub 模式（置顶/待办同步
 * syncPrefsFromHub 因此被跳过，见 historyPins.ts）。共享同一 promise
 * 让两次挂载拿到同一份结果。token 提交（handleTokenSubmit）强制重跑
 * 并刷新缓存。
 */
let modeDetectPromise: ReturnType<typeof transport.detectMode> | null = null
function detectModeOnce(): ReturnType<typeof transport.detectMode> {
  modeDetectPromise ??= transport.detectMode()
  return modeDetectPromise
}

/**
 * 角色探测：hub 的 access-role。返回 admin / user / guest 完整身份；
 *
 * 只回答「出示的这把是谁」——不写 store，身份进场由调用方决定。
 */
async function detectAccessRole(): Promise<import('./api/types').AccessRole | null> {
  try {
    return await transport.accessRole()
  } catch {
    return null
  }
}

/**
 * 开机代际：StrictMode 的 setup→cleanup→setup 会让上一轮 boot 在 await 之后
 * 继续跑，而它接下来就是 setConnectionMode → abortInflight，会打断**新一轮
 * 挂载**正在飞的 probeAccess（后者被 catch 成 'error'，本该弹出的密钥门禁就
 * 被跳过了，之后每个请求都 401）。每轮 boot 只在自己的代际仍是最新时往下走。
 */
let bootGen = 0

/**
 * Agent-view layout (TUI):
 *   [status bar]
 *   [scrollback …………]  ← j/k select · ←/→ fold · Enter view
 *   [turn status line?] ← busy only (TUI turn_status between scrollback and prompt)
 *   [permission strip?] / [plan approval?]
 *   [prompt + info line]
 *   [block viewer modal?] / [question modal?] / [mcp panel?]
 */
export default function App() {
  const initTheme = useThemeStore((s) => s.init)
  const uiMotion = useFePrefs((s) => s.fePrefs.uiMotion)
  const [phase, setPhase] = useState<AccessPhase>('checking')
  const [gateError, setGateError] = useState<string>()
  const [submitting, setSubmitting] = useState(false)
  /** 纯 local 门禁的机器名（来自免鉴权的 /api/hosts，别在文案里甩裸 hostId）。 */
  const [localHostName, setLocalHostName] = useState<string>()
  /** 角色：guest 走只读壳；admin 走原来的完整界面。 */
  const [role, setRole] = useState<AccessRole>('admin')
  /** 切访客时本地没存过访客令牌（或存的那把已失效）：弹访客令牌门禁。 */
  const [guestGate, setGuestGate] = useState(false)
  const [guestGateError, setGuestGateError] = useState<string>()

  const [currentPath, setCurrentPath] = useState(() => window.location.pathname)

  useEffect(() => {
    const handlePopState = () => setCurrentPath(window.location.pathname)
    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [])

  useEffect(() => initTheme(), [initTheme])

  // 弹窗入场动画的 CSS 开关：AnimatedCollapse 直接读 store，弹窗走根节点属性。
  useEffect(() => {
    const root = document.documentElement
    root.dataset.gnMotion = uiMotion === false ? 'off' : 'on'
    return () => {
      delete root.dataset.gnMotion
    }
  }, [uiMotion])

  // 开机三步，顺序要紧：① 认模式（只看免鉴权的 /api/hosts）② 过 hub 门
  // （**只问 hub 那把**）③ 门后才去探本机近路。近路探测放在门禁之前会把
  // 「这台要不要第二把钥匙」提前摊到用户脸上，也正是要避免的那条回头路。
  const boot = useCallback(async () => {
    const myGen = ++bootGen
    setPhase('checking')
    // 分享链接（#g=<token>）先于一切：把 fragment 里的访客令牌采纳进访客
    // 槽并清掉地址栏的 fragment。
    transport.adoptSharedToken()
    captureInitialDeepLink()
    const { mode, hubUrl, localHostId, localHostName: name, authRequired } =
      await detectModeOnce()
    if (myGen !== bootGen) return
    setLocalHostName(name)
    // 模式不可知（网络失败）：不改连接模式、不动任何密钥槽，只报「连不上、
    // 可重试」。曾经这里盲判 local，连带把刚输入的 hub 凭据当残留抹掉。
    if (!mode) {
      setPhase('unreachable')
      return
    }
    transport.setConnectionMode(mode, hubUrl)
    // 内嵌前端直连 capri-host 时记录本机 hostId + 它要不要钥匙：hub 模式下
    // 选中本机即可直连本地，局域网 IP 打开内嵌页也认得出自己、升得了 hub。
    transport.setLocalHostId(localHostId ?? null, authRequired === true)
    // 这次用哪一格做门禁：管理员优先；分享链接已抢先置成 guest。管理员槽
    // 为空、访客槽有货时用访客槽——只存过访客令牌的浏览器刷新后直接回访客
    // 视图，而不是被管理员门禁挡住。
    transport.chooseStartupCredential()
    let r = await transport.probeAccess()
    if (myGen !== bootGen) return
    // 访客槽那把没通过（多半是分享链接已失效）：清掉它再用管理员槽试一次。
    // 本来就登录过管理员的用户刷新一个过期链接，不该被挡在门外。
    if (r === 'need_token' && transport.getCredentialSource() === 'guest') {
      transport.dropGuestCredential()
      if (transport.hasAdminToken()) {
        transport.chooseStartupCredential()
        r = await transport.probeAccess()
        if (myGen !== bootGen) return
      }
    }
    if (r === 'need_token') {
      setGateError(
        transport.getAccessToken()
          ? '密钥无效或已过期，请重新输入'
          : undefined,
      )
      setPhase('gate')
      return
    }
    // 角色探测只在 hub 模式有意义（local 没有用户体系）。放在进入主
    // 界面之前：访客要渲染的是只读壳，普通用户渲染完整壳但受 hub 数据
    // 范围限制，任何人都不该先闪一下错误的界面。
    let accessIdentity: import('./api/types').AccessRole | null = null
    if (mode === 'hub') {
      accessIdentity = await detectAccessRole()
      if (myGen !== bootGen) return
      if (!accessIdentity) {
        setPhase('unreachable')
        return
      }
    }
    setPromptAccount(transport.prefsOrigin(), mode === 'local' ? 'local' : accessIdentity)
    if (accessIdentity?.role === 'guest') {
      setRole('guest')
      useChatStore.getState().enterGuestSession(accessIdentity)
    } else {
      // 普通用户与管理员走同一个完整壳；hub 仍按 token 过滤 host。
      setRole(accessIdentity?.role === 'user' ? 'user' : 'admin')
      transport.settleAdminCredential()
    }
    setPhase('ready')
    // 门已经过了（hub 或本机），才去找近路：默认直连本机，探不过再问一把。
    // 访客不探：白名单只在 hub 上，本机直连等于绕过它。
    if (mode === 'hub' && accessIdentity?.role !== 'guest') void transport.discoverLocalHost()
  }, [])

  useEffect(() => {
    void boot()
  }, [boot])

  useEffect(() => {
    if (phase !== 'unreachable') return
    const retry = () => {
      if (document.hidden || !navigator.onLine) return
      modeDetectPromise = null
      void boot()
    }
    const timer = window.setTimeout(retry, 5000)
    window.addEventListener('online', retry)
    document.addEventListener('visibilitychange', retry)
    return () => {
      clearTimeout(timer)
      window.removeEventListener('online', retry)
      document.removeEventListener('visibilitychange', retry)
    }
  }, [boot, phase])

  // 门禁那把被拒（服务端换了 FE_TOKEN / 密钥被轮换 / 访客令牌被吊销）。
  // transport 已经清掉对应的槽；这里负责把人带回正确的位置：访客被拒回
  // 管理员界面（管理员那把没被动过），管理员被拒回门禁。
  useEffect(() => {
    if (phase !== 'ready') return
    return transport.onHubAuthInvalid(() => {
      if (role === 'guest') {
        useChatStore.getState().exitGuestSession()
        setRole('admin')
        if (transport.hasAdminToken()) {
          modeDetectPromise = null
          void boot()
        } else {
          setGateError('访客令牌已失效，请重新登录')
          setPhase('gate')
        }
        return
      }
      clearAccountView()
      setGateError('Hub 密钥已变更或失效，请重新输入')
      setPhase('gate')
    })
  }, [phase, role, boot])

  const handleTokenSubmit = useCallback(async (token: string) => {
    setSubmitting(true)
    setGateError(undefined)
    try {
      transport.setAccessToken(token)
      // Token 就绪后重新判定连接模式，拿回权威结果并刷新去重缓存，
      // 后续挂载不再用旧值。
      const next = await transport.detectMode()
      modeDetectPromise = Promise.resolve(next)
      setLocalHostName(next.localHostName)
      if (!next.mode) {
        setGateError('连不上服务，请稍后重试')
        return
      }
      transport.setConnectionMode(next.mode, next.hubUrl)
      transport.setLocalHostId(next.localHostId ?? null, next.authRequired === true)
      const r = await transport.probeAccess()
      if (r === 'ok') {
        const identity = next.mode === 'hub' ? await detectAccessRole() : null
        if (next.mode === 'hub' && !identity) {
          setPhase('unreachable')
          return
        }
        setPromptAccount(transport.prefsOrigin(), next.mode === 'local' ? 'local' : identity)
        if (identity?.role === 'guest') {
          setRole('guest')
          useChatStore.getState().enterGuestSession(identity)
        } else {
          setRole(identity?.role === 'user' ? 'user' : 'admin')
          transport.settleAdminCredential()
        }
        setPhase('ready')
        if (next.mode === 'hub' && identity?.role !== 'guest') void transport.discoverLocalHost()
        return
      }
      if (r === 'need_token') {
        setGateError('密钥无效，请检查后重试')
        return
      }
      setGateError('无法连接 Hub，请稍后重试')
    } finally {
      setSubmitting(false)
    }
  }, [])

  /**
   * 顶栏 host 列表里的「切换到访客模式」。
   *
   * - 存过访客令牌：拿它向 hub 复核，成功就换壳；令牌失效（被吊销 / 过期）
   *   则弹门禁要一把新的。管理员登录全程保留，取消就留在原界面。
   * - 没存过：弹门禁，用户输入后再验。
   */
  const handleEnterGuest = useCallback(async () => {
    const r = await transport.enterGuestMode()
    if (r === 'ok') {
      const identity = transport.getGuestIdentity()
      if (identity) {
        useChatStore.getState().enterGuestSession(identity)
        setRole('guest')
      }
      return
    }
    setGuestGateError(
      r === 'invalid'
        ? '存下的访客令牌已失效，请重新输入'
        : r === 'error'
          ? '无法验证访客令牌，请检查网络后重试'
          : undefined,
    )
    setGuestGate(true)
  }, [])

  /** 访客门禁提交：验过才换壳，失败留在门禁里改。 */
  const handleGuestTokenSubmit = useCallback(async (token: string) => {
    setSubmitting(true)
    setGuestGateError(undefined)
    try {
      const identity = await transport.tryGuestToken(token)
      if (!identity) {
        setGuestGateError('这把不是有效的访客令牌，请核对后重试')
        return
      }
      useChatStore.getState().enterGuestSession(identity)
      setGuestGate(false)
      setRole('guest')
    } finally {
      setSubmitting(false)
    }
  }, [])

  if (phase === 'checking') return <AppSkeleton animated={uiMotion !== false} />

  if (phase === 'unreachable') {
    return (
      <div className="flex h-full min-h-0 flex-col items-center justify-center gap-3 bg-gn-bg-base px-4 text-center font-ui">
        <p className="text-[13px] text-gn-fg">无法连接到服务</p>
        {/* 整段一行到底：中文段落换行会在 JSX 里被折成空格，读起来像漏字。 */}
        <p className="max-w-sm text-[12px] leading-relaxed text-gn-muted">
          暂时无法确认连接或账号，已保存的访问密钥保持不变。网络恢复后会自动重试。
        </p>
        <button
          type="button"
          onClick={() => {
            modeDetectPromise = null
            void boot()
          }}
          className="rounded-md px-3 py-1.5 text-[12px] text-gn-fg hover:bg-gn-bg-highlight"
        >
          重试
        </button>
      </div>
    )
  }

  if (phase === 'gate') {
    return (
      <AccessTokenGate
        error={gateError}
        submitting={submitting}
        // 纯 local（Host 没配 HUB_URL）时门后没有 Hub，问的是这台机器自己的
        // 钥匙——文案别再提 Hub。模式在 setConnectionMode 时已定。
        local={transport.getConnectionMode() === 'local'}
        hostName={localHostName}
        onSubmit={handleTokenSubmit}
      />
    )
  }

  if (currentPath === '/settings' && role !== 'guest') {
    return <HostSettingsPage />
  }

  if (role === 'guest') {
    return (
      <GuestShell
        onExit={() => {
          // 退出访客：切回管理员令牌槽（那把从来没被顶掉）。管理员槽还在
          // 就直接重跑启动链回主界面，否则回门禁。
          useChatStore.getState().exitGuestSession()
          modeDetectPromise = null
          setRole('admin')
          if (transport.hasAdminToken()) {
            void boot()
          } else {
            setGateError(undefined)
            setPhase('gate')
          }
        }}
      />
    )
  }

  return (
    <>
      <AppShell
        role={role}
        onLogout={() => {
          clearAccountView()
          transport.logout()
          setGateError(undefined)
          setPhase('gate')
        }}
        onEnterGuest={() => void handleEnterGuest()}
      />
      {/* 切访客时本地没存过访客令牌（或存的那把已失效）：全屏问一把。
          盖在管理员壳之上（不卸载它），取消就原样回去，管理员会话不受影响。 */}
      {guestGate && (
        <div className="fixed inset-0 z-[70] bg-gn-bg-base">
          <AccessTokenGate
            guest
            submitting={submitting}
            error={guestGateError}
            onSubmit={handleGuestTokenSubmit}
            onCancel={() => {
              setGuestGate(false)
              setGuestGateError(undefined)
            }}
          />
        </div>
      )}
    </>
  )
}

/**
 * 访客壳：只读视图。
 *
 * 挂载：顶栏（静态 host + 会话 + 令牌状态 + hub/host 层错误）、WorkspaceBar、
 * Scrollback、只读 Composer、会话统计条、BlockViewer、ToastStack。其余面板
 * 一律不挂——没有侧栏、没有审批/问题卡（访客不可能成为审批人）、没有
 * 设置/MCP/Git。
 */
export function GuestShell({ onExit }: { onExit: () => void }) {
  const init = useChatStore((s) => s.init)
  const upgrade = useChatStore(s => s.hostUpgradeRequired)
  const guestSessions = useChatStore((s) => s.guestSessions)
  const selectedHostId = useChatStore((s) => s.selectedHostId)
  const sessionId = useChatStore((s) => s.sessionId)
  const switchGuestSession = useChatStore((s) => s.switchGuestSession)
  const historyLoading = useChatStore((s) => s.historyLoading)
  const historyLoadedAt = useChatStore((s) => s.historyLoadedAt)
  const historyLoadError = useChatStore((s) => s.historyLoadError)
  const entryCount = useChatStore((s) => s.entries.length)
  // 滚动区导航/折叠/查看器保留；Esc→取消、Ctrl+C→取消、双击 Esc→rewind
  // 由 useScrollbackKeys 的 guest 分支关闭。
  useScrollbackKeys({ guest: true })
  useEffect(() => init(), [init])

  // 默认会话加载：白名单第一条（transport.setGuestMode 已把 host 夹到它）。
  //
  // 这里的重试不是冗余：StrictMode 的 setup→cleanup→setup 会在第一次
  // loadHistory 的 fetch 途中 disconnect()，被 abort 的那次不会自己复位
  // historyLoading；没有 admin 那条 host `hello` 兜底，访客视图就会停在
  // 加载态。条件是「没有历史、没有在加载、没有失败」→ 再拉一次，最多两次。
  const attempts = useRef({ key: '', n: 0 })
  useEffect(() => {
    if (upgrade || guestSessions.length === 0) return
    if (historyLoading || historyLoadError) return
    if (historyLoadedAt || entryCount > 0) return
    const target = guestSessions.find(s => s.hostId === selectedHostId && s.sessionId === sessionId) ?? guestSessions[0]
    if (!target) return
    // 重试预算按会话重置：切换会话后允许新一轮重试。
    const key = `${target.hostId}:${target.sessionId}`
    if (attempts.current.key !== key) attempts.current = { key, n: 0 }
    if (attempts.current.n >= 2) return
    attempts.current.n += 1
    void switchGuestSession(target)
  }, [
    upgrade,
    guestSessions,
    selectedHostId,
    sessionId,
    historyLoading,
    historyLoadedAt,
    historyLoadError,
    entryCount,
    switchGuestSession,
  ])

  return (
    <div className="flex h-full h-[100dvh] min-h-0 flex-col overflow-hidden overscroll-none bg-gn-bg-base text-gn-fg font-ui transition-colors duration-150">
      <GuestTopBar onExit={onExit} />
      <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <Scrollback guest />
        {/* 访客的状态行长在 Composer 里（guest 只读态）：会话在跑还是在等
            管理员应答，由那一行承担，不再另挂一条。 */}
        {/* Composer 保留可见（访客看得到输入区与模型/模式读数），但以
            guest 只读态挂载：输入框禁用，菜单与发送入口都不渲染。 */}
        {upgrade ? <UpgradeNotice /> : <Composer guest />}
        {/* /api/session-stats 在访客白名单里（只读聚合），统计条与管理员壳
            同款挂载；无数据时它自己留底距占位。 */}
        <SessionStatsBar />
      </main>
      <BlockViewer />
      <ToastStack />
    </div>
  )
}

function UpgradeNotice() {
  return <p role="alert" className="px-4 py-5 text-center text-sm text-gn-fg">{upgradeMessage}</p>
}

type ShellProps = {
  role: Exclude<AccessRole, 'guest'>
  onLogout: () => void
  /** 左上角 host 列表里「切换到访客模式」。 */
  onEnterGuest: () => void
}

function AppShell(props: ShellProps) {
  const init = useChatStore((s) => s.init)
  const mode = useChatStore((s) => s.mode)
  const hosts = useChatStore((s) => s.hosts)
  const selectedHostId = useChatStore((s) => s.selectedHostId)
  const runtimeHost = useChatStore((s) => s.runtimeHost)
  const conn = useChatStore((s) => s.conn)
  const sessionId = useChatStore((s) => s.sessionId)
  const sessions = useChatStore((s) => s.sessions)
  const workspaces = useChatStore((s) => s.workspaces)
  const historyLoading = useChatStore((s) => s.historyLoading)
  const switchHost = useChatStore((s) => s.switchHost)
  const continueSession = useChatStore((s) => s.continueSession)
  useEffect(() => {
    const disconnect = init()
    return () => {
      disconnect()
      clearHubPreferences()
    }
  }, [init])
  useEffect(() => {
    initUiNotifications()
  }, [])
  // 通知深链直跳（?host=...&session=...）：等目标 host 就绪后切换到指定会话。
  useEffect(() => {
    const target = peekDeepLink()
    if (!target) return
    if (mode === 'hub' && target.hostId) {
      if (hosts.length === 0) return
      if (!hosts.some((h) => h.hostId === target.hostId)) {
        consumeDeepLink()
        return
      }
      if (selectedHostId !== target.hostId) {
        void switchHost(target.hostId)
        return
      }
    }
    if (!target.sessionId) {
      consumeDeepLink()
      return
    }
    if (conn !== 'ready' && conn !== 'busy') return
    if (mode === 'hub' && target.hostId && runtimeHost !== target.hostId) return
    if (sessionId === target.sessionId) {
      consumeDeepLink()
      return
    }
    if (historyLoading) return
    const fromRoster = sessions.find((row) => row.sessionId === target.sessionId)
    const fromWorkspace = !fromRoster
      ? workspaces.flatMap((g) => g.sessions).find((row) => row.sessionId === target.sessionId)
      : undefined
    const matched = fromRoster ?? fromWorkspace
    if (matched) {
      consumeDeepLink()
      void continueSession(target.sessionId, matched.cwd || '')
      return
    }
    // 名册或历史摘要尚未返回时等一小会再兜底直接恢复（无需 cwd 也可由 host 补全）。
    const timer = window.setTimeout(() => {
      const latest = peekDeepLink()
      if (!latest || latest.sessionId !== target.sessionId) return
      consumeDeepLink()
      void useChatStore.getState().continueSession(target.sessionId!, '')
    }, 1200)
    return () => clearTimeout(timer)
  }, [mode, hosts, selectedHostId, runtimeHost, conn, sessionId, sessions, workspaces, historyLoading, switchHost, continueSession])
  return (
    <HostOverviewProvider>
      <SplitWorkspace onLogout={props.onLogout}>
        {(onSplit, onSwitchPane) => <ChatView {...props} onSplit={onSplit} onSwitchPane={onSwitchPane} />}
      </SplitWorkspace>
    </HostOverviewProvider>
  )
}

function ChatView({ role, onLogout, onEnterGuest, onSplit, onSwitchPane }: ShellProps & {
  onSplit?: () => void
  onSwitchPane?: () => void
}) {
  const { useChatStore } = usePane()
  const upgrade = useChatStore(s => s.hostUpgradeRequired)
  const interactive = useChatStore(canRespond)
  const readOnlyDiff = useChatStore(s => !s.xaiRequests.some(r => r.interactionKind === 'diff_review'))
  const privateScope = useChatStore(extensionScope)
  const { mcpOpen, openMcp, closeMcp } = useMcpPanel()
  const [gitOpen, setGitOpen] = useState(false)
  const closeGit = () => setGitOpen(false)
  const [hostSlot, setHostSlot] = useState<HTMLDivElement | null>(null)
  useScrollbackKeys()

  return (
    <div className={`${onSplit ? 'gn-app h-[100dvh]' : 'gn-pane flex-1'} flex min-h-0 flex-col overflow-hidden overscroll-none bg-gn-bg-base text-gn-fg font-ui transition-colors duration-150`}>
      <TopBar
        hostSlot={hostSlot}
        onOpenMcp={mcpOpen ? closeMcp : openMcp}
        onOpenGit={() => setGitOpen((v) => !v)}
        mcpOpen={mcpOpen}
        gitOpen={gitOpen}
        onSplit={onSplit}
        onSwitchPane={onSwitchPane}
        compact={!onSplit}
        onLogout={onLogout}
        onEnterGuest={onSplit ? onEnterGuest : undefined}
      />
      <div className="gn-workspace flex min-h-0 flex-1">
        {/* Persistent desktop history sidebar; mobile history lives in the TopBar dropdown. */}
        {onSplit && <HistorySidebar hostRef={setHostSlot} />}
        <main className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
          {/* Workspace + git — sticky scrollback header (TUI status-bar left). */}
          <MessageFilesProvider>
            <Scrollback onOpenMcp={openMcp} />
          </MessageFilesProvider>
          {/* Composer + strips stay in flow at the bottom of main — no
              overlay, so no bottom padding hacks. The composer wrapper is
              intentionally not a scroll container (its floating panels —
              slash menu / queue / question card — must not be clipped). */}
          {interactive && <ApprovalStrip />}
          {interactive && <PlanApproval />}
          <CancelPanel />
          {interactive && <McpElicitCard />}
          {upgrade ? <UpgradeNotice /> : <Composer />}
          {/* 会话统计条：独立组件，位于 composer 下方（host 聚合数据，
              仅展示；空会话时零高度不占布局）。 */}
          <SessionStatsBar />
        </main>
      </div>
      <BlockViewer />
      {interactive && <QuestionModal />}
      {interactive && <FolderTrustCard />}
      {(interactive || readOnlyDiff) && <DiffReviewModal />}
      <RuntimePanels key={`runtime-${privateScope}`} mcpOpen={mcpOpen} closeMcp={closeMcp} />
      <SettingsHost key={`settings-${privateScope}`} role={role} />
      {gitOpen && <GitPanel open onClose={closeGit} />}
      <AppOverlays />
      <ToastStack />
      {/* 本机近路的第二把钥匙：只在 hub 登录后、选中了本机 host 且那台确实
          要钥匙时弹出（见 components/HostKeyModal.tsx）。 */}
      <HostKeyHost />
      {/* 右键「分享只读链接」的单例宿主（访客壳不挂）。 */}
      <ShareGuestHost />
    </div>
  )
}
