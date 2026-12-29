import '../../../theme/codex-settings.css'
import { usePane } from '../../../hooks/usePane'
import { useCodexTheme } from '../../../store/theme'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Check,
  Cpu,
  Eye,
  EyeOff,
  Globe,
  Power,
  Radio,
  RefreshCw,
  Save,
  Shield,
  Unlink,
} from 'lucide-react'
import { Spinner } from '../../ui/Spinner'
import { ToastStack } from '../../ui/ToastStack'
import { SESSION_PATH } from '../../../api/types/session.generated'
import { newIdempotencyKey } from '../../../api/idempotency'
import { configFingerprint, credentialMatchesField, mergeRuntimeUpdate, normalizeHubURL, runtimeCommandsChanged, saveNeedsRestart, saveStatusText, settingsHostTarget } from '../../../lib/settingsHost'
import { detectRuntime, hostSettings, type HostConfig, type RuntimeStatus, type RuntimeUpdate } from '../../../api/hostSettings'
import { RuntimeSettings } from './RuntimeSettings'

interface HubState {
  configured: boolean
  hubUrl?: string
  hostId?: string
  hostName?: string
  paired: boolean
  connected: boolean
  transport?: string
  uptimeSec?: number
  lastError?: string
  storedUrl?: string
  canReuse?: boolean
}

function formatDuration(sec?: number): string {
  if (!sec || sec <= 0) return '0 秒'
  if (sec < 60) return `${sec} 秒`
  if (sec < 3600) return `${Math.floor(sec / 60)} 分钟`
  const hours = Math.floor(sec / 3600)
  const mins = Math.floor((sec % 3600) / 60)
  return `${hours} 小时 ${mins} 分`
}

const hostSections = [
  { id: 'service', label: '本机服务', icon: Radio },
  { id: 'hub', label: 'Hub 中继连接', icon: Globe },
  { id: 'proxy', label: '出网代理', icon: Shield },
  { id: 'runtimes', label: 'Agent 运行时', icon: Cpu },
  { id: 'preferences', label: '系统偏好', icon: Power },
]

interface HostSettingsProps {
  embedded?: { hostId: string | null; active: boolean; onRuntimeStatus?: (status: RuntimeStatus) => void }
}

export function HostSettingsPage({ embedded }: HostSettingsProps) {
  const { pushToast, transport } = usePane()
  const codexTheme = useCodexTheme()
  const mainRef = useRef<HTMLElement>(null)
  const [section, setSection] = useState('service')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [actionBusy, setActionBusy] = useState(false)
  const [saveStatus, setSaveStatus] = useState('')

  // 原始配置备份（用于对比是否有需重启的变更）
  const [initialConfig, setInitialConfig] = useState<HostConfig>({})
  const [config, setConfig] = useState<HostConfig>({})
  const [hubState, setHubState] = useState<HubState | null>(null)
  const [hostVersion, setHostVersion] = useState('')

  // 表单临时编辑字段
  const [pairCode, setPairCode] = useState('')
  const [rePairExpanded, setRePairExpanded] = useState(false)
  const [showToken, setShowToken] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [runtimeHotReload, setRuntimeHotReload] = useState(false)
  const [runtimeSwitches, setRuntimeSwitches] = useState(false)
  const [runtimeRevision, setRuntimeRevision] = useState(0)
  const [runtimeEnv, setRuntimeEnv] = useState<string[]>([])
  const [waitingForRestart, setWaitingForRestart] = useState<string>()
  const [loadError, setLoadError] = useState('')
  const onRestart = useCallback(() => {
    setWaitingForRestart(undefined)
    setSaveStatus('Host 已重启，已读取当前运行时能力。')
  }, [])

  // `/settings` 是托盘打开的「这台 Host 自己的设置页」：页面由哪台 host
  // 提供，所有请求就必须固定发给这台。该页不初始化会话列表，没有
  // selectedHostId；不钉的话 hub 模式会把请求交给它自己的默认 host
  // （最近心跳的那台），状态轮询和保存配置都可能落到别的机器上。
  // 这个 effect 必须排在下面的取数 effect 之前，保证首个请求前已经钉好。
  // 应用内只使用当前连接，不能为了打开设置而切换整页会话的 Host。
  const pinnedHostId = embedded ? null : settingsHostTarget(window.location.search, transport.pageHostId())
  const active = embedded?.active ?? true
  const wrongDevice = () => {
    if (!embedded || transport.getConnectionMode() === 'local') return false
    return !embedded.hostId || transport.getHost() !== embedded.hostId
  }
  const missingTarget = embedded ? wrongDevice() : !pinnedHostId && transport.getConnectionMode() === 'hub'
  useEffect(() => {
    if (pinnedHostId && transport.getHost() !== pinnedHostId) {
      transport.setHost(pinnedHostId)
    }
  }, [transport, pinnedHostId])

  // 读取配置与 Hub 状态
  const fetchData = useCallback(async () => {
    try {
      const [cfgRes, hubRes, probeRes] = await Promise.all([
        hostSettings(undefined, transport),
        transport.apiFetch(SESSION_PATH.HubState).then((r) => r.json()),
        // 版本是附加信息，读不到不影响设置页主流程。
        transport.apiFetch(SESSION_PATH.Probe).then((r) => r.json()).catch(() => null),
      ])

      setConfig(cfgRes.config)
      setInitialConfig(cfgRes.config)
      setRuntimeEnv(cfgRes.runtimeEnv ?? [])
      setRuntimeHotReload(cfgRes.runtimeHotReload === true)
      setRuntimeSwitches(cfgRes.runtimeSwitches === true)
      setLoadError('')
      if (hubRes.ok && hubRes.hub) {
        setHubState(hubRes.hub)
      }
      if (probeRes?.ok && typeof probeRes.version === 'string') {
        setHostVersion(probeRes.version)
      }
    } catch (e) {
      setLoadError('读取设置失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setLoading(false)
    }
  }, [transport])

  useEffect(() => {
    if (missingTarget) return
    void fetchData()
  }, [fetchData, missingTarget])

  useEffect(() => {
    if (missingTarget || !active || loadError) return
    const timer = setInterval(async () => {
      try {
        const res = await transport.apiFetch(SESSION_PATH.HubState).then((r) => r.json())
        if (res.ok && res.hub) {
          setHubState(res.hub)
        }
      } catch {
        // 静默
      }
    }, 3000)
    return () => clearInterval(timer)
  }, [transport, active, loadError, missingTarget])

  const requiresRestart = useMemo(
    () => saveNeedsRestart(initialConfig, config, runtimeHotReload),
    [initialConfig, config, runtimeHotReload],
  )

  const checkHours = config.update_check_hours ?? 24
  const formDirty = configFingerprint(config) !== configFingerprint(initialConfig)
  const reuseReady =
    credentialMatchesField(config.hub_url ?? '', hubState?.storedUrl) && !rePairExpanded

  // 校验绑定安全策略
  const isLAN = config.bind === '0.0.0.0'
  const bindPolicyError = useMemo(() => {
    if (isLAN && !(config.fe_token ?? '').trim()) {
      return '绑定到局域网（0.0.0.0）必须设置本机访问密钥（FE_TOKEN），以防局域网未授权访问。'
    }
    return null
  }, [isLAN, config.fe_token])

  async function applyRuntime(update: RuntimeUpdate) {
    if (wrongDevice() || saving) return
    setSaving(true)
    setSaveError('')
    setSaveStatus('')
    try {
      const patch = typeof update === 'string' ? { [update + '_bin']: await detectRuntime(update, transport) } : update
      if (wrongDevice()) return
      const res = await hostSettings(patch, transport)
      const merge = (current: HostConfig) => mergeRuntimeUpdate(current, initialConfig, res.config, update)
      setInitialConfig(merge)
      setConfig(merge)
      setRuntimeRevision(revision => revision + 1)
      if (!res.runtimeHotReload || waitingForRestart) setSaveStatus(saveStatusText(true))
    } finally {
      setSaving(false)
    }
  }

  const handleSave = async () => {
    if (wrongDevice()) return
    if (bindPolicyError) {
      pushToast('配置校验不通过: ' + bindPolicyError)
      return
    }

    setSaving(true)
    setSaveStatus('')
    setSaveError('')
    try {
      // Send only edits, keeping concurrent tray changes, environment defaults
      // and backend-only credentials out of this page's write request.
      const edits = Object.entries(config).filter(([key, value]) => initialConfig[key as keyof HostConfig] !== value)
      const res = await hostSettings(Object.fromEntries(edits), transport)
      const needsRestart = saveNeedsRestart(initialConfig, config, res.runtimeHotReload)
      if (runtimeHotReload && runtimeCommandsChanged(initialConfig, config)) {
        setRuntimeRevision(revision => revision + 1)
      }
      setInitialConfig(res.config)
      setConfig(res.config)
      setRuntimeEnv(res.runtimeEnv ?? [])
      if (needsRestart && res.running?.instanceId) {
        setWaitingForRestart(res.running.instanceId)
      }
      setSaveStatus(saveStatusText(needsRestart || !!waitingForRestart))
    } catch (e) {
      setSaveError('保存失败：' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setSaving(false)
    }
  }

  // 立即配对
  const handlePair = async () => {
    if (wrongDevice()) return
    if (!pairCode.trim()) {
      pushToast('请输入 6 位 Hub 配对码')
      return
    }
    setActionBusy(true)
    try {
      const res = await transport
        .apiFetch(SESSION_PATH.HubPair, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            hubUrl: config.hub_url,
            code: pairCode.trim(),
          }),
        }, { idempotencyKey: newIdempotencyKey() })
        .then((r) => r.json())

      if (!res.ok) {
        throw new Error(res.error || '配对失败')
      }
      setHubState(res.hub)
      setPairCode('')
      setRePairExpanded(false)
      pushToast(`配对成功，已连上 Hub：${res.hub.hubUrl}`)
    } catch (e) {
      pushToast('配对失败: ' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setActionBusy(false)
    }
  }

  // 立即复用已有凭证
  const handleReuse = async () => {
    if (wrongDevice()) return
    setActionBusy(true)
    try {
      const res = await transport
        .apiFetch(SESSION_PATH.HubReuse, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ hubUrl: config.hub_url }),
        }, { idempotencyKey: newIdempotencyKey() })
        .then((r) => r.json())

      if (!res.ok) {
        throw new Error(res.error || '复用凭证连接失败')
      }
      setHubState(res.hub)
      pushToast(`已通过存留凭证连接到 Hub：${res.hub.hubUrl}`)
    } catch (e) {
      pushToast('连接失败: ' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setActionBusy(false)
    }
  }

  // 断开 Hub
  const handleDisconnect = async () => {
    if (wrongDevice()) return
    setActionBusy(true)
    try {
      const res = await transport
        .apiFetch(SESSION_PATH.HubDisconnect, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: '{}',
        }, { idempotencyKey: newIdempotencyKey() })
        .then((r) => r.json())

      if (!res.ok) {
        throw new Error(res.error || '断开失败')
      }
      setHubState(res.hub)
      setConfig((prev) => ({ ...prev, hub_url: '' }))
      pushToast('已断开 Hub，当前已恢复为仅本机独立模式')
    } catch (e) {
      pushToast('断开失败: ' + (e instanceof Error ? e.message : String(e)))
    } finally {
      setActionBusy(false)
    }
  }

  if (missingTarget || loadError || loading) {
    return (
      <div className="gn-host-settings-state">
        {missingTarget ? (
          <p>{embedded ? '请先选择要配置的设备。' : '请从目标设备的托盘菜单打开设置，或在地址中指定 ?host=设备ID。'}</p>
        ) : loadError ? (
          <>
            <p role="alert">{loadError}</p>
            <button type="button" className="text-gn-link" onClick={() => void fetchData()}>重新读取</button>
          </>
        ) : (
          <p role="status" className="flex items-center gap-2"><RefreshCw size={16} className="animate-spin" />正在读取 Capri 设置…</p>
        )}
      </div>
    )
  }

  function trackSection(main: HTMLElement) {
    const bottom = main.scrollTop + main.clientHeight >= main.scrollHeight - 1
    const top = main.getBoundingClientRect().top + 64
    const current = hostSections.findLast(({ id }) => {
      const element = main.querySelector('#' + id)
      return element && element.getBoundingClientRect().top <= top
    })
    setSection(bottom ? 'preferences' : current?.id ?? 'service')
  }

  return (
    <div className="gn-host-settings">
      {!embedded && (
        <nav aria-label="Capri 设置分类">
          <span>Capri 设置</span>
          {hostSections.map(({ id, label, icon: Icon }) => (
            <button key={id} type="button" aria-current={section === id ? 'location' : undefined}
              onClick={() => mainRef.current?.querySelector('#' + id)?.scrollIntoView()}>
              <Icon size={16} aria-hidden />{label}
            </button>
          ))}
        </nav>
      )}
      <main ref={mainRef} onScroll={embedded ? undefined : e => trackSection(e.currentTarget)}>
        <header>
          <h1>Capri 设置</h1>
          <p className="text-gn-muted">{initialConfig.host_name || initialConfig.host_id || '本机'}{hostVersion && ' · Host ' + hostVersion}</p>
        </header>
        {/* 1. 本机配置 */}
        <section id="service" className="space-y-4">
          <div className="flex items-center gap-2 border-b border-gn-prompt-border pb-3">
            <Radio size={16} aria-hidden />
            <h2>本机服务</h2>
          </div>

          <div className="gn-host-fields">
            <div>
              <label htmlFor="host-name" className="block mb-1.5">设备显示名</label>
              <input
                id="host-name"
                type="text"
                value={config.host_name ?? ''}
                onChange={(e) => setConfig({ ...config, host_name: e.target.value })}
                placeholder="例如 MacBook-Pro / Windows-PC"
                className="w-full rounded border border-gn-prompt-border bg-gn-bg-base px-3 py-1.5 text-[13px] text-gn-fg outline-none focus:border-gn-cyan"
              />
              <p className="mt-1 text-gn-muted">网页端和 Hub 列表上的设备标识名称</p>
            </div>

            <div>
              <label htmlFor="host-id" className="block mb-1.5">Host ID</label>
              <input
                id="host-id"
                type="text"
                value={config.host_id ?? ''}
                readOnly
                className="w-full rounded border border-gn-prompt-border bg-gn-bg-highlight/50 px-3 py-1.5 text-[13px] text-gn-muted font-mono outline-none cursor-not-allowed"
              />
              <p className="mt-1 text-gn-muted">系统自动生成，历史会话关联标识</p>
            </div>

            <div>
              <label htmlFor="host-port" className="block mb-1.5">监听端口</label>
              <input
                id="host-port"
                type="number"
                value={config.port ?? 8765}
                onChange={(e) => setConfig({ ...config, port: parseInt(e.target.value, 10) || 8765 })}
                className="w-full rounded border border-gn-prompt-border bg-gn-bg-base px-3 py-1.5 text-[13px] text-gn-fg font-mono outline-none focus:border-gn-cyan"
              />
            </div>

            <div>
              <label className="block mb-1.5">访问范围</label>
              <div className="gn-host-bind" role="group" aria-label="访问范围">
                <button
                  aria-pressed={!isLAN}
                  title="127.0.0.1"
                  type="button"
                  onClick={() => setConfig({ ...config, bind: '127.0.0.1' })}
                >
                  仅本机
                </button>
                <button
                  aria-pressed={isLAN}
                  title="0.0.0.0"
                  type="button"
                  onClick={() => setConfig({ ...config, bind: '0.0.0.0' })}
                >
                  局域网
                </button>
              </div>
            </div>

            <div className="col-span-full">
              <label htmlFor="host-token" className="block mb-1.5">
                本机访问密钥 (FE_TOKEN)
              </label>
              <div className="relative">
                <input
                  id="host-token"
                  type={showToken ? 'text' : 'password'}
                  value={config.fe_token ?? ''}
                  onChange={(e) => setConfig({ ...config, fe_token: e.target.value })}
                  placeholder="仅本机访问可留空；局域网访问必填"
                  className={`w-full rounded border bg-gn-bg-base px-3 py-1.5 pr-10 text-[13px] text-gn-fg font-mono outline-none ${
                    bindPolicyError ? 'border-gn-red' : 'border-gn-prompt-border focus:border-gn-cyan'
                  }`}
                />
                <button
                  type="button"
                  aria-label={showToken ? '隐藏密钥' : '显示密钥'}
                  onClick={() => setShowToken(!showToken)}
                  className="absolute right-0.5 top-1/2 grid size-8 -translate-y-1/2 place-items-center text-gn-muted hover:text-gn-fg"
                >
                  {showToken ? <EyeOff size={15} /> : <Eye size={15} />}
                </button>
              </div>
              {bindPolicyError && <p className="mt-1 text-[11px] text-gn-red">{bindPolicyError}</p>}
            </div>
          </div>
        </section>

        {/* 2. Hub 中继连接 */}
        <section id="hub" className="space-y-4">
          <div className="flex items-center justify-between border-b border-gn-prompt-border pb-3">
            <div className="flex items-center gap-2">
              <Globe size={16} aria-hidden />
              <h2>Hub 中继连接</h2>
            </div>
            {/* 状态徽标 */}
            {hubState && (
              <div className="flex min-w-0 items-center gap-2 text-[13px]">
                {hubState.connected ? (
                  <span className="flex items-center gap-1.5 text-gn-green">
                    <span className="h-2 w-2 rounded-full bg-gn-green animate-pulse" />
                    已连接 · {hubState.transport?.toUpperCase() || 'ONLINE'} (
                    {formatDuration(hubState.uptimeSec)})
                  </span>
                ) : hubState.configured ? (
                  hubState.paired ? (
                    <span className="flex items-center gap-1.5 text-gn-yellow">
                      <span className="h-2 w-2 rounded-full bg-gn-yellow" />
                      连接中… {hubState.lastError ? `(${hubState.lastError})` : ''}
                    </span>
                  ) : (
                    <span className="flex items-center gap-1.5 text-gn-yellow">
                      <span className="h-2 w-2 rounded-full bg-gn-yellow" />
                      未配对
                    </span>
                  )
                ) : (
                  <span className="text-gn-muted">未配置 Hub</span>
                )}
              </div>
            )}
          </div>

          <div className="space-y-4">
            <div>
              <label htmlFor="hub-url" className="block mb-1.5">Hub 服务器地址</label>
              <div className="gn-host-actions">
                <input
                  id="hub-url"
                  type="text"
                  value={config.hub_url ?? ''}
                  onChange={(e) => setConfig({ ...config, hub_url: e.target.value })}
                  placeholder="https://hub.example.com 或 http://192.168.1.10:8787"
                  className="flex-1 rounded border border-gn-prompt-border bg-gn-bg-base px-3 py-1.5 text-[13px] text-gn-fg outline-none focus:border-gn-cyan"
                />
                {normalizeHubURL(hubState?.hubUrl || config.hub_url || '') && (
                  <button
                    type="button"
                    onClick={() => {
                      const url = normalizeHubURL(hubState?.hubUrl || config.hub_url || '')
                      if (url) window.open(url, '_blank', 'noopener,noreferrer')
                    }}
                    className="rounded border border-gn-prompt-border px-3 py-1.5 text-[12px] text-gn-fg hover:bg-gn-bg-highlight"
                  >
                    打开 Hub
                  </button>
                )}
                {hubState?.configured && (
                  <button
                    type="button"
                    disabled={actionBusy}
                    onClick={() => void handleDisconnect()}
                    className="flex items-center gap-1 rounded border border-gn-red/40 bg-gn-red/10 px-3 py-1.5 text-[12px] text-gn-red hover:bg-gn-red/20 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {actionBusy ? <Spinner size={13} /> : <Unlink size={13} />}
                    <span>断开 Hub</span>
                  </button>
                )}
              </div>
            </div>

            {/* 凭证诊断与配对操作 */}
            {hubState && reuseReady ? (
              <div className={`space-y-2 ${
                codexTheme
                  ? 'rounded-xl bg-gn-bg-hover p-3.5'
                  : 'mb-2 rounded-[4px] border border-gn-prompt-border bg-gn-bg-code p-3 font-mono'
              }`}>
                <p className="text-[12px] text-gn-fg flex items-center gap-1.5">
                  <Check size={14} className="text-gn-green" />
                  <span>
                    已保存凭证
                    <code className="text-gn-fg2 font-mono">{hubState.storedUrl}</code>
                  </span>
                </p>
                <div className="flex flex-wrap gap-2.5 pt-1">
                  {!hubState.connected && (
                    <button
                      type="button"
                      disabled={actionBusy}
                      onClick={() => void handleReuse()}
                      className="inline-flex items-center gap-1.5 rounded bg-gn-green/20 px-3 py-1 text-[12px] font-medium text-gn-green hover:bg-gn-green/30 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      {actionBusy ? <Spinner size={11} /> : null}
                      使用已保存的凭证连接
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setRePairExpanded(true)}
                    className="rounded border border-gn-prompt-border px-3 py-1 text-[12px] text-gn-muted hover:text-gn-fg"
                  >
                    重新配对
                  </button>
                </div>
              </div>
            ) : (
              <div className="space-y-3 pt-1">
                <label htmlFor="hub-code" className="block text-[12px] text-gn-muted">输入 Hub 配对码</label>
                <div className="gn-host-actions">
                  <input
                    id="hub-code"
                    type="text"
                    maxLength={6}
                    value={pairCode}
                    onChange={(e) => setPairCode(e.target.value.toUpperCase())}
                    placeholder="6 位配对码 (如 ABC234)"
                    className="w-48 rounded border border-gn-prompt-border bg-gn-bg-base px-3 py-1.5 text-[13px] font-mono tracking-widest text-gn-fg outline-none focus:border-gn-cyan"
                  />
                  <button
                    type="button"
                    disabled={actionBusy || !pairCode.trim()}
                    onClick={() => void handlePair()}
                    className="flex items-center gap-1.5 rounded bg-gn-cyan px-4 py-1.5 text-[13px] font-medium text-gn-bg-dark hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {actionBusy ? <Spinner size={12} /> : null}
                    <span>立即配对</span>
                  </button>
                  {rePairExpanded && (
                    <button
                      type="button"
                      onClick={() => {
                        setRePairExpanded(false)
                        setPairCode('')
                      }}
                      className="rounded px-3 py-1.5 text-[12px] text-gn-muted hover:text-gn-fg"
                    >
                      取消
                    </button>
                  )}
                </div>
                <p className="text-gn-muted">
                  从 Hub 控制台或日志获取配对码，15 分钟内有效。
                </p>
              </div>
            )}
          </div>
        </section>

        {/* 3. 出网代理 */}
        <section id="proxy" className="space-y-4">
          <div className="flex items-center gap-2 border-b border-gn-prompt-border pb-3">
            <Shield size={16} aria-hidden />
            <h2>出网代理</h2>
          </div>

          <div className="gn-host-fields">
            <div>
              <label htmlFor="host-proxy" className="block mb-1.5">代理服务器地址</label>
              <input
                id="host-proxy"
                type="text"
                value={config.proxy ?? ''}
                onChange={(e) => setConfig({ ...config, proxy: e.target.value })}
                placeholder="http://127.0.0.1:7890 或 socks5://..."
                className="w-full rounded border border-gn-prompt-border bg-gn-bg-base px-3 py-1.5 text-[13px] font-mono text-gn-fg outline-none focus:border-gn-cyan"
              />
            </div>

            <div>
              <label htmlFor="host-no-proxy" className="block mb-1.5">排除地址 (No Proxy)</label>
              <input
                id="host-no-proxy"
                type="text"
                value={config.no_proxy ?? ''}
                onChange={(e) => setConfig({ ...config, no_proxy: e.target.value })}
                placeholder="localhost,127.0.0.1,.local"
                className="w-full rounded border border-gn-prompt-border bg-gn-bg-base px-3 py-1.5 text-[13px] font-mono text-gn-fg outline-none focus:border-gn-cyan"
              />
            </div>
          </div>
          <div className="space-y-3.5 pt-1">
            <label className="flex items-center justify-between cursor-pointer">
              <div className="space-y-0.5">
                <span className="text-gn-fg">Agent 代理</span>
                <p className="text-gn-muted">
                  本机启动的 Agent 使用上面的代理。关闭后 Agent 直连。
                </p>
              </div>
              <input
                type="checkbox"
                checked={config.agent_proxy ?? true}
                onChange={(e) => setConfig({ ...config, agent_proxy: e.target.checked })}
                className="h-4 w-4 rounded accent-gn-cyan cursor-pointer"
              />
            </label>
            <label className="flex items-center justify-between cursor-pointer">
              <div className="space-y-0.5">
                <span className="text-gn-fg">Hub 代理</span>
                <p className="text-gn-muted">
                  与 Hub 的中继连接走上面的代理。关闭后 Host 直连 Hub。
                </p>
              </div>
              <input
                type="checkbox"
                checked={config.hub_proxy ?? true}
                onChange={(e) => setConfig({ ...config, hub_proxy: e.target.checked })}
                className="h-4 w-4 rounded accent-gn-cyan cursor-pointer"
              />
            </label>
            <label className="flex items-center justify-between cursor-pointer">
              <div className="space-y-0.5">
                <span className="text-gn-fg">优先使用 QUIC 连接 Hub</span>
                <p className="text-gn-muted">
                  开启后优先尝试 QUIC，不可用时自动回退 WebSocket。
                </p>
              </div>
              <input
                type="checkbox"
                checked={config.hub_quic ?? false}
                onChange={(e) => setConfig({ ...config, hub_quic: e.target.checked })}
                className="h-4 w-4 rounded accent-gn-cyan cursor-pointer"
              />
            </label>
          </div>
          <p className="text-[11px] text-gn-muted leading-relaxed">
            地址留空时使用系统网络设置里的代理；系统未开代理则直连。两个开关相互独立。
          </p>
        </section>

        <RuntimeSettings revision={runtimeRevision} config={config} setConfig={setConfig} onRuntimeStatus={embedded?.onRuntimeStatus}
          onApply={runtimeSwitches ? applyRuntime : undefined}
          environment={runtimeEnv} waitingForRestart={waitingForRestart} onRestart={onRestart} saving={saving} />

        {/* 5. 系统偏好 */}
        <section id="preferences" className="space-y-4">
          <div className="flex items-center gap-2 border-b border-gn-prompt-border pb-3">
            <Power size={16} aria-hidden />
            <h2>系统偏好</h2>
          </div>

          <div className="space-y-3.5">
            <label className="flex items-center justify-between cursor-pointer">
              <div className="space-y-0.5">
                <span className="text-gn-fg">打开应用时启动 Host</span>
                <p className="text-gn-muted">启动 Capri 托盘/菜单栏时自动启动 Host 引擎。</p>
              </div>
              <input
                type="checkbox"
                checked={config.start_host_on_launch ?? true}
                onChange={(e) => setConfig({ ...config, start_host_on_launch: e.target.checked })}
                className="h-4 w-4 rounded accent-gn-cyan cursor-pointer"
              />
            </label>
            <label className="flex items-center justify-between cursor-pointer">
              <div className="space-y-0.5">
                <span className="text-gn-fg">登录时启动 Capri</span>
                <p className="text-gn-muted">登录系统后自动启动托盘/菜单栏应用。</p>
              </div>
              <input
                type="checkbox"
                checked={config.start_at_login ?? false}
                onChange={(e) => setConfig({ ...config, start_at_login: e.target.checked })}
                className="h-4 w-4 rounded accent-gn-cyan cursor-pointer"
              />
            </label>
            <label className="flex items-center justify-between cursor-pointer">
              <div className="space-y-0.5">
                <span className="text-gn-fg">阻止电脑休眠</span>
                <p className="text-gn-muted">Host 运行期间阻止系统休眠，屏幕仍可正常息屏。</p>
              </div>
              <input
                type="checkbox"
                checked={config.keep_awake ?? false}
                onChange={(e) => setConfig({ ...config, keep_awake: e.target.checked })}
                className="h-4 w-4 rounded accent-gn-cyan cursor-pointer"
              />
            </label>
            <label className="flex items-center justify-between gap-3 border-t border-gn-prompt-border pt-3.5">
              <div className="space-y-0.5">
                <span className="text-gn-fg">检查更新频率</span>
                <p className="text-gn-muted">托盘从 GitHub Releases 检查 Capri 正式版。</p>
              </div>
              <select
                className="shrink-0 rounded border border-gn-prompt-border bg-gn-bg-base px-2 py-1 text-gn-fg"
                value={checkHours}
                onChange={(e) => setConfig({ ...config, update_check_hours: Number(e.target.value) })}
              >
                <option value={0}>仅手动</option>
                {[...new Set([1, 6, 12, 24, 168, checkHours])].filter(Boolean).sort((a, b) => a - b).map(hours =>
                  <option key={hours} value={hours}>每 {hours} 小时</option>
                )}
              </select>
            </label>
            <label className="flex items-center justify-between gap-3 cursor-pointer">
              <div className="space-y-0.5">
                <span className="text-gn-fg">空闲时自动重启更新</span>
                <p className="text-gn-muted">
                  {checkHours === 0 ? '仅手动检查时，请从托盘安装更新。' : '发现新版本后自动下载，等所有会话空闲再重启 Capri。'}
                </p>
              </div>
              <input
                type="checkbox"
                disabled={checkHours === 0}
                checked={checkHours > 0 && !!config.auto_update_when_idle}
                onChange={(e) => setConfig({ ...config, auto_update_when_idle: e.target.checked })}
                className="h-4 w-4 shrink-0 rounded accent-gn-cyan cursor-pointer disabled:opacity-50"
              />
            </label>
          </div>
        </section>

      </main>

      <footer className="border-t border-gn-prompt-border py-3">
        <div className="flex items-center gap-4">
          <p className="min-w-0 flex-1 text-[12px] leading-snug" role="status">
            {saveError ? (
              <span className="text-gn-red">{saveError}</span>
            ) : !formDirty && saveStatus ? (
              <span className="text-gn-green">{saveStatus}</span>
            ) : requiresRestart ? (
              <span className="text-gn-yellow">这些修改保存后需要手动重启 Host 才生效。</span>
            ) : null}
          </p>
          <button
            type="button"
            disabled={saving || !formDirty || !!bindPolicyError}
            onClick={() => void handleSave()}
            className="flex shrink-0 items-center gap-1.5 text-[13px] font-medium transition enabled:hover:opacity-90"
          >
            {saving ? <Spinner size={14} /> : <Save size={14} />}
            <span>{saving ? '保存中…' : '保存'}</span>
          </button>
        </div>
      </footer>
      {!embedded && <ToastStack />}
    </div>
  )
}
