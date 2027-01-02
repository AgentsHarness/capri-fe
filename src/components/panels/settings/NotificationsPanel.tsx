import { useEffect, useState } from 'react'
import { Send, Shuffle } from 'lucide-react'
import { usePane } from '../../../hooks/usePane'
import type { NotifyConfigUpdate, NotifyConfigView, NotifyEventsConfig } from '../../../api/rpc/notifications'
import { CopyButton } from '../../ui/CopyButton'
import { Spinner } from '../../ui/Spinner'
import { SettingRow, SettingsGroup, ToggleTabs } from './SettingsRows'

const DEFAULT_EVENTS: NotifyEventsConfig = {
  approvalRequired: true,
  turnComplete: true,
  error: true,
  taskComplete: true,
}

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

/** 设置 → 推送通知：当前账号的 ntfy 配置。 */
export function NotificationsPanel() {
  const { pushToast, transport } = usePane()
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [testing, setTesting] = useState(false)
  const [error, setError] = useState<string>()

  const [enabled, setEnabled] = useState(false)
  const [serverUrl, setServerUrl] = useState('')
  const [topic, setTopic] = useState('')
  const [tokenInput, setTokenInput] = useState('')
  const [clearToken, setClearToken] = useState(false)
  const [hasToken, setHasToken] = useState(false)
  const [defaultServerUrl, setDefaultServerUrl] = useState('https://ntfy.sh')
  const [skipWhenViewing, setSkipWhenViewing] = useState(true)
  const [events, setEvents] = useState<NotifyEventsConfig>(DEFAULT_EVENTS)

  const applyView = (v: NotifyConfigView) => {
    setEnabled(v.enabled)
    setServerUrl(v.serverUrl)
    setTopic(v.topic)
    setHasToken(v.hasToken)
    setTokenInput('')
    setClearToken(false)
    setDefaultServerUrl(v.defaultServerUrl || 'https://ntfy.sh')
    setSkipWhenViewing(v.skipWhenViewing)
    setEvents(v.events)
  }

  useEffect(() => {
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
  }, [transport])

  const buildPayload = (): NotifyConfigUpdate => {
    const payload: NotifyConfigUpdate = {
      enabled,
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

  const save = async () => {
    setSaving(true)
    setError(undefined)
    try {
      const view = await transport.putNotifications(buildPayload())
      applyView(view)
      pushToast('推送配置已保存', { type: 'success' })
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e)
      setError(msg)
      pushToast(msg, { type: 'error' })
    } finally {
      setSaving(false)
    }
  }

  const test = async () => {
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
    setEvents((prev) => ({ ...prev, [key]: !prev[key] }))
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
              className="inline-flex min-h-8 shrink-0 items-center gap-1 rounded border border-gn-prompt-border/70 px-2 py-1 text-[11.5px] text-gn-fg2 hover:bg-gn-bg-highlight hover:text-gn-fg disabled:opacity-40 sm:min-h-0"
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
            onClick={() => setSkipWhenViewing((v) => !v)}
          />
        </SettingRow>
      </SettingsGroup>

      {error ? (
        <div role="alert" className="px-3 pt-2.5 text-[11.5px] text-gn-red sm:px-4">
          {error}
        </div>
      ) : null}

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
          onClick={() => void test()}
          className="inline-flex min-h-9 items-center gap-1.5 rounded border border-gn-prompt-border/70 px-3 py-1.5 text-[12px] text-gn-fg2 hover:bg-gn-bg-highlight hover:text-gn-fg disabled:cursor-not-allowed disabled:opacity-40 sm:min-h-8"
        >
          {testing ? <Spinner size={12} /> : <Send size={12} aria-hidden />}
          发送测试
        </button>
      </div>
    </section>
  )
}
