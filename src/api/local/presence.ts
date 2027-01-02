/**
 * 页面焦点与用户活跃度上报（用于 Hub 侧免打扰判定）。
 *
 * 性能设计：
 * - 高频事件（pointermove/wheel/keydown）入口只有一个布尔判断（!armed），
 *   冷却期 25s 内零 Date.now()、零对象分配、零 React 状态更新。
 * - 切后台/失焦时立即发一次 active:false（去重，不重复发送）；
 *   无操作超过 Hub 侧 60s 阈值后自动失效，无需前端额外发空闲帧。
 */

export const PRESENCE_HEARTBEAT_MS = 25_000

export type PresenceReporter = {
  /** 建连/重连后立刻同步当前焦点状态。 */
  syncNow: () => void
  /** 卸载全部监听并清理定时器。 */
  stop: () => void
}

export function isPageFocusedAndVisible(): boolean {
  if (typeof document === 'undefined') return false
  if (document.hidden) return false
  if (typeof document.hasFocus === 'function') return document.hasFocus()
  return true
}

const ACTIVITY_EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'pointermove'] as const
const PASSIVE_CAPTURE: AddEventListenerOptions = { passive: true, capture: true }

export function createPresenceReporter(send: (active: boolean) => void): PresenceReporter {
  let armed = true
  let rearmTimer: ReturnType<typeof setTimeout> | null = null
  let lastSentActive: boolean | null = null
  let stopped = false

  const clearRearm = () => {
    if (rearmTimer != null) {
      clearTimeout(rearmTimer)
      rearmTimer = null
    }
  }

  const emit = (active: boolean, force = false) => {
    if (stopped) return
    if (!active) {
      clearRearm()
      armed = true
      if (!force && lastSentActive === false) return
      lastSentActive = false
      send(false)
      return
    }
    armed = false
    clearRearm()
    rearmTimer = setTimeout(() => {
      rearmTimer = null
      armed = true
    }, PRESENCE_HEARTBEAT_MS)
    lastSentActive = true
    send(true)
  }

  const onActivity = () => {
    if (!armed) return
    if (!isPageFocusedAndVisible()) return
    emit(true)
  }

  const onFocusOrVisibility = () => {
    if (isPageFocusedAndVisible()) {
      emit(true)
    } else {
      emit(false)
    }
  }

  const hasDom = typeof window !== 'undefined' && typeof document !== 'undefined'
  if (hasDom) {
    for (const ev of ACTIVITY_EVENTS) {
      window.addEventListener(ev, onActivity, PASSIVE_CAPTURE)
    }
    window.addEventListener('focus', onFocusOrVisibility)
    window.addEventListener('blur', onFocusOrVisibility)
    document.addEventListener('visibilitychange', onFocusOrVisibility)
  }

  return {
    syncNow() {
      emit(isPageFocusedAndVisible(), true)
    },
    stop() {
      if (stopped) return
      stopped = true
      clearRearm()
      if (hasDom) {
        for (const ev of ACTIVITY_EVENTS) {
          window.removeEventListener(ev, onActivity, PASSIVE_CAPTURE)
        }
        window.removeEventListener('focus', onFocusOrVisibility)
        window.removeEventListener('blur', onFocusOrVisibility)
        document.removeEventListener('visibilitychange', onFocusOrVisibility)
      }
    },
  }
}
