import type { NotifyConfigView, NotifyEventsConfig } from '../api/rpc/notifications'
import { KEY } from '../lib/keys'
import { loadJSON, saveJSON } from '../lib/storage'

/**
 * 浏览器通知与 ntfy 推送共享的统一配置（单份设置，双渠道共用）。
 *
 * - Hub 模式：与 Hub `/api/notifications` 同步，并在 localStorage 做本地缓存；
 * - 本机直连模式：直接持久化在 localStorage（`capri-fe.notifications`）。
 */

export type NotifyCategory = keyof NotifyEventsConfig

export type SharedNotifyPrefs = {
  browserEnabled: boolean
  skipWhenViewing: boolean
  events: NotifyEventsConfig
}

export type NotifEvent =
  | 'turn_stalled'
  | 'turn_complete'
  | 'approval_required'
  | 'session_ready'
  | 'task_complete'
  | 'agent_error'

export const DEFAULT_NOTIFY_EVENTS: NotifyEventsConfig = {
  approvalRequired: true,
  turnComplete: true,
  error: true,
  taskComplete: true,
}

export const DEFAULT_SHARED_NOTIFY_PREFS: SharedNotifyPrefs = {
  browserEnabled: false,
  skipWhenViewing: true,
  events: { ...DEFAULT_NOTIFY_EVENTS },
}

function normalizeEvents(raw: unknown): NotifyEventsConfig {
  const o = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>)
    : {}
  return {
    approvalRequired: o.approvalRequired !== false,
    turnComplete: o.turnComplete !== false,
    error: o.error !== false,
    taskComplete: o.taskComplete !== false,
  }
}

function normalizePrefs(raw: unknown): SharedNotifyPrefs {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return {
      browserEnabled: DEFAULT_SHARED_NOTIFY_PREFS.browserEnabled,
      skipWhenViewing: DEFAULT_SHARED_NOTIFY_PREFS.skipWhenViewing,
      events: { ...DEFAULT_NOTIFY_EVENTS },
    }
  }
  const o = raw as Record<string, unknown>
  return {
    browserEnabled: o.browserEnabled === true,
    skipWhenViewing: o.skipWhenViewing !== false,
    events: normalizeEvents(o.events),
  }
}

function clonePrefs(p: SharedNotifyPrefs): SharedNotifyPrefs {
  return {
    browserEnabled: p.browserEnabled,
    skipWhenViewing: p.skipWhenViewing,
    events: { ...p.events },
  }
}

let currentPrefs: SharedNotifyPrefs = normalizePrefs(loadJSON<unknown>(KEY.notifications, null))
const listeners = new Set<() => void>()

function emitChange(): void {
  for (const fn of listeners) fn()
}

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (ev) => {
    if (ev.key !== KEY.notifications) return
    currentPrefs = normalizePrefs(loadJSON<unknown>(KEY.notifications, null))
    emitChange()
  })
}

export function getNotifyPrefs(): SharedNotifyPrefs {
  return clonePrefs(currentPrefs)
}

export function setNotifyPrefs(
  patch: Partial<Omit<SharedNotifyPrefs, 'events'>> & { events?: Partial<NotifyEventsConfig> },
): SharedNotifyPrefs {
  const next: SharedNotifyPrefs = {
    browserEnabled: patch.browserEnabled ?? currentPrefs.browserEnabled,
    skipWhenViewing: patch.skipWhenViewing ?? currentPrefs.skipWhenViewing,
    events: {
      ...currentPrefs.events,
      ...(patch.events ?? {}),
    },
  }
  currentPrefs = next
  saveJSON(KEY.notifications, next)
  emitChange()
  return clonePrefs(next)
}

export function applyHubNotifyConfig(
  view: Pick<NotifyConfigView, 'browserEnabled' | 'skipWhenViewing' | 'events'>,
): SharedNotifyPrefs {
  return setNotifyPrefs({
    browserEnabled: view.browserEnabled === true,
    skipWhenViewing: view.skipWhenViewing !== false,
    events: normalizeEvents(view.events),
  })
}

export function onNotifyPrefsChange(fn: () => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export async function syncNotifyPrefsFromHub(
  loader: () => Promise<NotifyConfigView>,
): Promise<SharedNotifyPrefs | null> {
  try {
    const view = await loader()
    return applyHubNotifyConfig(view)
  } catch {
    return null
  }
}

/** 当前标签页是否处于后台或失焦状态。 */
export function tabUnfocused(): boolean {
  if (typeof document === 'undefined') return true
  return document.hidden || !document.hasFocus()
}

export type BrowserNotificationPermission = 'unsupported' | NotificationPermission

export function browserNotificationPermission(): BrowserNotificationPermission {
  if (typeof Notification === 'undefined') return 'unsupported'
  return Notification.permission
}

export async function requestBrowserNotificationPermission(): Promise<BrowserNotificationPermission> {
  if (typeof Notification === 'undefined') return 'unsupported'
  if (Notification.permission !== 'default') return Notification.permission
  try {
    const result = await Promise.resolve(Notification.requestPermission())
    return result === 'granted' || result === 'denied' || result === 'default'
      ? result
      : Notification.permission
  } catch {
    return Notification.permission
  }
}

/**
 * 判定当前是否应当发送浏览器系统通知（遵循与 ntfy 共享的事件开关与免打扰设置）：
 * - `browserEnabled` 关闭或对应事件关闭 → 不发；
 * - 开启「当前正在查看时免打扰」且用户正聚焦查看同一会话 → 不发；
 * - 页面失焦或查看其他会话 → 允许发（点击通知可直接跳转到该会话）。
 */
export function shouldBrowserNotify(
  category: NotifyCategory,
  opts?: { viewingThisSession?: boolean },
): boolean {
  if (!currentPrefs.browserEnabled) return false
  if (!currentPrefs.events[category]) return false
  if (currentPrefs.skipWhenViewing && opts?.viewingThisSession && !tabUnfocused()) {
    return false
  }
  return true
}

function eventToCategory(ev: NotifEvent): NotifyCategory | null {
  switch (ev) {
    case 'approval_required':
      return 'approvalRequired'
    case 'turn_complete':
      return 'turnComplete'
    case 'task_complete':
      return 'taskComplete'
    case 'agent_error':
    case 'turn_stalled':
      return 'error'
    default:
      return null
  }
}

/** 兼容旧调用入口：映射到统一的共享通知开关判定。 */
export function shouldNotify(ev: NotifEvent, viewingThisSession = false): boolean {
  const category = eventToCategory(ev)
  if (!category) return false
  return shouldBrowserNotify(category, { viewingThisSession })
}

/** 发送一条浏览器系统通知；未授权或不可用时返回 false。 */
export function systemNotify(
  title: string,
  body: string,
  action?: { tag?: string; open?: () => void },
): boolean {
  if (
    typeof Notification === 'undefined' ||
    Notification.permission !== 'granted'
  ) {
    return false
  }
  try {
    const options: NotificationOptions = action?.tag ? { body, tag: action.tag } : { body }
    const notification = new Notification(title, options)
    if (action?.open) {
      notification.onclick = () => {
        window.focus()
        notification.close()
        action.open?.()
      }
    }
    return true
  } catch {
    return false
  }
}
