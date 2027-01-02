import { useEffect, useState } from 'react'
import { Send, Shuffle } from 'lucide-react'
import { usePane } from '../../../hooks/usePane'
import type { NotifyConfigUpdate, NotifyConfigView, NotifyEventsConfig } from '../../../api/rpc/notifications'
import {
  applyHubNotifyConfig,
  browserNotificationPermission,
  DEFAULT_NOTIFY_EVENTS,
  getNotifyPrefs,
  requestBrowserNotificationPermission,
  setNotifyPrefs,
  systemNotify,
  type BrowserNotificationPermission,
} from '../../../store/notifyConfig'
import { CopyButton } from '../../ui/CopyButton'
import { Spinner } from '../../ui/Spinner'
import { SettingRow, SettingsGroup, ToggleTabs } from './SettingsRows'

function randomTopic(): string {
  const bytes = new Uint8Array(8)
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(bytes)
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256)
  }
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  return `capri-${hex}`
}

const inputClass =
  'min-h-8 w-full min-w-0 rounded border border-gn-prompt-border bg-gn-bg-dark px-2 py-1 font-mono text-[12px] text-gn-fg outline-none placeholder:text-gn-gray-dim focus:border-gn-cyan sm:min-h-0'

const inlineBtnClass =
  'inline-flex min-h-8 shrink-0 items-center gap-1 rounded border border-gn-prompt-border/70 px-2 py-1 text-[11.5px] text-gn-fg2 hover:bg-gn-bg-highlight hover:text-gn-fg disabled:cursor-not-allowed disabled:opacity-40 sm:min-h-0'

/** 设置 → 通知设置：浏览器通知与 ntfy 推送共用同一套事件与免打扰设置。 */
export function NotificationsPanel() {
  const { pushToast, transport, useChatStore } = usePane()
  const isHub = useChatStore((s) => s.mode === 'hub')
  const [loading, setLoading] = useState(isHub)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [error, setError] = useState<string>()

  const initialLocal = getNotifyPrefs()
  const [browserEnabled, setBrowserEnabled] = useState(initialLocal.browserEnabled)
  const [permission, setPermission] = useState<BrowserNotificationPermission>(() => browserNotificationPermission())
  const [enabled, setEnabled] = useState(false)
  const [serverUrl, setServerUrl] = useState('')
  const [topic, setTopic] = useState('')
  const [tokenInput, setTokenInput] = useState('')
  const [clearToken, setClearToken] = useState(false)
  const [hasToken, setHasToken] = useState(false)
  const [defaultServerUrl, setDefaultServerUrl] = useState('https://ntfy.sh')
  const [skipWhenViewing, setSkipWhenViewing] = useState(initialLocal.skipWhenViewing)
  const [events, setEvents] = useState<NotifyEventsConfig>(initialLocal.events ?? DEFAULT_NOTIFY_EVENTS)

  const applyView = (v: NotifyConfigView) => {
    setBrowserEnabled(v.browserEnabled)
    setEnabled(v.enabled)
    setServerUrl(v.serverUrl)
    setTopic(v.topic)
    setHasToken(v.hasToken)
    setTokenInput('')
    setClearToken(false)
    setDefaultServerUrl(v.defaultServerUrl || 'https://ntfy.sh')
    setSkipWhenViewing(v.skipWhenViewing)
    setEvents(v.events)
    applyHubNotifyConfig(v)
  }

  useEffect(() => {
    setPermission(browserNotificationPermission())
    if (!isHub) {
      const local = getNotifyPrefs()
      setBrowserEnabled(local.browserEnabled)
      setSkipWhenViewing(local.skipWhenViewing)
      setEvents(local.events)
      setLoading(false)
      setError(undefined)
      return
    }
    let alive = true
    setLoading(true)
    setError(undefined)
    void transport
      .getNotifications()
      .then((view) => {
        if (!alive) return
        applyView(view)
      })
      .catch((e: unknown) => {
        if (!alive) return
        setError(e instanceof Error ? e.message : String(e))
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => {
      alive = false
    }
  }, [transport, isHub])

  const buildPayload = (): NotifyConfigUpdate => {
    const payload: NotifyConfigUpdate = {
      enabled,
      browserEnabled,
      serverUrl: serverUrl.trim(),
      topic: topic.trim(),
      skipWhenViewing,
      events,
    }
    if (clearToken) {
      payload.token = ''
    } else if (tokenInput.trim() !== '') {
      payload.token = tokenInput.trim()
    }
    return payload
  }

  const toggleBrowser = async () => {
    setError(undefined)
    if (browserEnabled) {
      setBrowserEnabled(false)
      if (!isHub) setNotifyPrefs({ browserEnabled: false })
      return
    }
    const perm = await requestBrowserNotificationPermission()
    setPermission(perm)
    if (perm === 'unsupported') {
      setError('当前浏览器不支持桌面通知')
      return
    }
    if (perm !== 'granted') {
      setError('浏览器未授予通知权限，请在站点设置中允许')
      return
    }
    setBrowserEnabled(true)
    if (!isHub) setNotifyPrefs({ browserEnabled: true })
  }

  const authorizeBrowser = async () => {
    setError(undefined)
    const perm = await requestBrowserNotificationPermission()
    setPermission(perm)
    if (perm !== 'granted') {
      setError('浏览器未授予通知权限，请在站点设置中允许')
    }
  }

  const testBrowser = async () => {
    setError(undefined)
    const perm = await requestBrowserNotificationPermission()
    setPermission(perm)
    if (perm !== 'granted') {
      setError(perm === 'unsupported' ? '当前浏览器不支持桌面通知' : '浏览器未授予通知权限，请在站点设置中允许')
      return
    }
    const ok = systemNotify('Capri 测试通知', '浏览器通知已生效，后续审批和回合完成会提醒你。')
    if (ok) {
      pushToast('测试通知已发送', { type: 'success' })
    } else {
      const msg = '浏览器通知发送失败'
      setError(msg)
      pushToast(msg, { type: 'error' })
    }
  }

  const save = async () => {
    setSaving(true)
    setError(undefined)
    try {
      const view = await transport.putNotifications(buildPayload())
      applyView(view)
      pushToast('通知配置已保存', { type: 'success' })
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e)
      setError(msg)
      pushToast(msg, { type: 'error' })
    } finally {
      setSaving(false)
    }
  }

  const testNtfy = async () => {
    setTesting(true)
    setError(undefined)
    try {
      await transport.testNotifications(buildPayload())
      pushToast('测试通知已发送', { type: 'success' })
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e)
      setError(msg)
      pushToast(msg, { type: 'error' })
    } finally {
      setTesting(false)
    }
  }

  const toggleEvent = (key: keyof NotifyEventsConfig) => {
    setEvents((prev) => {
      const next = { ...prev, [key]: !prev[key] }
      if (!isHub) setNotifyPrefs({ events: next })
      return next
    })
  }

  const toggleSkipWhenViewing = () => {
    setSkipWhenViewing((v) => {
      const next = !v
      if (!isHub) setNotifyPrefs({ skipWhenViewing: next })
      return next
    })
  }

  if (loading) {
    return (
      <div className="flex items-center gap-2 px-4 py-6 text-[12px] text-gn-muted">
        <Spinner size={14} />
        加载中…
      </div>
    )
  }

  const busy = saving || testing

  return (
    <section className="pb-4">
      <SettingsGroup title="浏览器">
        <SettingRow label="浏览器通知">
          {permission === 'unsupported' ? (
            <span className="text-[11px] text-gn-muted">不支持</span>
          ) : permission === 'denied' ? (
            <span className="text-[11px] text-gn-red">已拦截</span>
          ) : browserEnabled && permission === 'default' ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void authorizeBrowser()}
              className={inlineBtnClass}
            >
              授权
            </button>
          ) : null}
          {permission !== 'unsupported' && permission !== 'denied' ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => void testBrowser()}
              className={inlineBtnClass}
            >
              测试
            </button>
          ) : null}
          <ToggleTabs
            title="浏览器通知"
            on={browserEnabled}
            disabled={busy || permission === 'unsupported'}
            onClick={() => void toggleBrowser()}
          />
        </SettingRow>
      </SettingsGroup>

      {isHub ? (
        <SettingsGroup title="ntfy">
          <SettingRow label="启用推送">
            <ToggleTabs
              title="启用推送"
              on={enabled}
              disabled={busy}
              onClick={() => setEnabled((v) => !v)}
            />
          </SettingRow>
          <SettingRow label="Topic" stackOnMobile>
            <div className="flex w-full min-w-0 items-center gap-1.5 sm:w-64">
              <input
                aria-label="Topic"
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                placeholder="capri-..."
                className={inputClass}
                disabled={busy}
              />
              <button
                type="button"
                disabled={busy}
                onClick={() => setTopic(randomTopic())}
                title="随机生成 Topic"
                className={inlineBtnClass}
              >
                <Shuffle size={12} aria-hidden />
                随机
              </button>
              {topic.trim() ? <CopyButton text={topic.trim()} /> : null}
            </div>
          </SettingRow>
          <SettingRow label="服务器" stackOnMobile>
            <input
              aria-label="服务器"
              value={serverUrl}
              onChange={(e) => setServerUrl(e.target.value)}
              placeholder={defaultServerUrl}
              className={`${inputClass} sm:w-64`}
              disabled={busy}
            />
          </SettingRow>
          <SettingRow label="Token" stackOnMobile>
            <div className="flex w-full min-w-0 items-center gap-1.5 sm:w-64">
              <input
                aria-label="Token"
                type="password"
                autoComplete="new-password"
                value={tokenInput}
                onChange={(e) => {
                  setTokenInput(e.target.value)
                  if (clearToken) setClearToken(false)
                }}
                placeholder={hasToken && !clearToken ? '已设置' : '可选'}
                className={inputClass}
                disabled={busy}
              />
              {hasToken && !clearToken ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setTokenInput('')
                    setClearToken(true)
                  }}
                  className="inline-flex min-h-8 shrink-0 items-center rounded border border-gn-prompt-border/70 px-2 py-1 text-[11.5px] text-gn-muted hover:text-gn-red disabled:opacity-40 sm:min-h-0"
                >
                  清除
                </button>
              ) : null}
            </div>
          </SettingRow>
        </SettingsGroup>
      ) : null}

      <SettingsGroup title="事件">
        <SettingRow label="审批与提问">
          <ToggleTabs
            title="审批与提问"
            on={events.approvalRequired}
            disabled={busy}
            onClick={() => toggleEvent('approvalRequired')}
          />
        </SettingRow>
        <SettingRow label="回合完成">
          <ToggleTabs
            title="回合完成"
            on={events.turnComplete}
            disabled={busy}
            onClick={() => toggleEvent('turnComplete')}
          />
        </SettingRow>
        <SettingRow label="执行错误">
          <ToggleTabs
            title="执行错误"
            on={events.error}
            disabled={busy}
            onClick={() => toggleEvent('error')}
          />
        </SettingRow>
        <SettingRow label="后台任务">
          <ToggleTabs
            title="后台任务"
            on={events.taskComplete}
            disabled={busy}
            onClick={() => toggleEvent('taskComplete')}
          />
        </SettingRow>
        <SettingRow label="当前正在查看时免打扰">
          <ToggleTabs
            title="当前正在查看时免打扰"
            on={skipWhenViewing}
            disabled={busy}
            onClick={toggleSkipWhenViewing}
          />
        </SettingRow>
      </SettingsGroup>

      {error ? (
        <div role="alert" className="px-3 pt-2.5 text-[11.5px] text-gn-red sm:px-4">
          {error}
        </div>
      ) : null}

      {isHub ? (
        <div className="flex flex-wrap items-center gap-2 px-3 pt-3 sm:px-4">
          <button
            type="button"
            disabled={busy}
            onClick={() => void save()}
            className="inline-flex min-h-9 items-center gap-1.5 rounded bg-gn-cyan/15 px-3.5 py-1.5 text-[12px] font-medium text-gn-cyan hover:bg-gn-cyan/25 disabled:cursor-not-allowed disabled:opacity-40 sm:min-h-8"
          >
            {saving ? <Spinner size={12} /> : null}
            保存
          </button>
          <button
            type="button"
            disabled={busy || !topic.trim()}
            onClick={() => void testNtfy()}
            className="inline-flex min-h-9 items-center gap-1.5 rounded border border-gn-prompt-border/70 px-3 py-1.5 text-[12px] text-gn-fg2 hover:bg-gn-bg-highlight hover:text-gn-fg disabled:cursor-not-allowed disabled:opacity-40 sm:min-h-8"
          >
            {testing ? <Spinner size={12} /> : <Send size={12} aria-hidden />}
            发送测试
          </button>
        </div>
      ) : null}
    </section>
  )
}
