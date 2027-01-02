import type { TransportCore } from '../transport'
import { AccessTokenError } from '../transport'

export type NotifyEventsConfig = {
  approvalRequired: boolean
  turnComplete: boolean
  error: boolean
  taskComplete: boolean
}

export type NotifyConfigView = {
  enabled: boolean
  browserEnabled: boolean
  serverUrl: string
  topic: string
  hasToken: boolean
  skipWhenViewing: boolean
  events: NotifyEventsConfig
  defaultServerUrl: string
  defaultServerConfigured: boolean
}

export type NotifyConfigUpdate = {
  enabled: boolean
  browserEnabled?: boolean
  serverUrl: string
  topic: string
  /** Omit to keep persisted token; pass '' to clear. */
  token?: string
  skipWhenViewing: boolean
  events: NotifyEventsConfig
}

type ErrorBody = { error?: string; ok?: boolean }

function apiBase(core: TransportCore): string {
  const origin = core.prefsOrigin()
  if (!origin) throw new Error('仅 Hub 模式支持推送通知')
  return origin
}

function asEvents(raw: unknown): NotifyEventsConfig {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  return {
    approvalRequired: o.approvalRequired !== false,
    turnComplete: o.turnComplete !== false,
    error: o.error !== false,
    taskComplete: o.taskComplete !== false,
  }
}

function asConfig(raw: unknown): NotifyConfigView {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('通知配置响应无效')
  }
  const c = raw as Record<string, unknown>
  return {
    enabled: c.enabled === true,
    browserEnabled: c.browserEnabled === true,
    serverUrl: typeof c.serverUrl === 'string' ? c.serverUrl : '',
    topic: typeof c.topic === 'string' ? c.topic : '',
    hasToken: c.hasToken === true,
    skipWhenViewing: c.skipWhenViewing !== false,
    events: asEvents(c.events),
    defaultServerUrl: typeof c.defaultServerUrl === 'string' ? c.defaultServerUrl : '',
    defaultServerConfigured: c.defaultServerConfigured === true,
  }
}

function assertOk(res: Response, data: ErrorBody, fallback: string): void {
  if (res.status === 401) {
    throw new AccessTokenError(
      typeof data.error === 'string' && data.error ? data.error : '需要有效的访问 token',
    )
  }
  if (!res.ok || data.ok === false) {
    throw new Error(
      typeof data.error === 'string' && data.error ? data.error : `${fallback} (${res.status})`,
    )
  }
}

async function hubRequest(
  core: TransportCore,
  path: string,
  init?: RequestInit,
): Promise<{ res: Response; data: ErrorBody & Record<string, unknown> }> {
  const res = await core.fetch(`${apiBase(core)}${path}`, init, { hubLevel: true })
  const data = (await res.json().catch(() => ({}))) as ErrorBody & Record<string, unknown>
  return { res, data }
}

export const notificationsRpc = {
  /** GET /api/notifications —— 当前账号的推送配置（不含明文 token）。 */
  async getNotifications(this: TransportCore): Promise<NotifyConfigView> {
    if (this.mode !== 'hub') throw new Error('仅 Hub 模式支持推送通知')
    const { res, data } = await hubRequest(this, '/api/notifications')
    assertOk(res, data, 'notifications failed')
    return asConfig(data.config)
  },

  /** PUT /api/notifications —— 更新当前账号的推送配置。 */
  async putNotifications(this: TransportCore, body: NotifyConfigUpdate): Promise<NotifyConfigView> {
    if (this.mode !== 'hub') throw new Error('仅 Hub 模式支持推送通知')
    const { res, data } = await hubRequest(this, '/api/notifications', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    assertOk(res, data, 'save notifications failed')
    return asConfig(data.config)
  },

  /** POST /api/notifications/test —— 发送一条测试通知。 */
  async testNotifications(this: TransportCore, config?: NotifyConfigUpdate): Promise<void> {
    if (this.mode !== 'hub') throw new Error('仅 Hub 模式支持推送通知')
    const { res, data } = await hubRequest(this, '/api/notifications/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config ? { config } : {}),
    })
    assertOk(res, data, 'test notification failed')
  },
}
