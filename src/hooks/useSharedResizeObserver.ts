/**
 * 共享 ResizeObserver：多个 AnimatedCollapse 等组件共用单个原生 observer，
 * 避免长会话里每展开一个块就分配一个 ResizeObserver 实例。
 *
 * 真实浏览器的尺寸通知（带 entry.target）经 requestAnimationFrame 合并派发，
 * 避免在 ResizeObserver 回调期同步写父容器 CSS 变量/高度引发
 * "ResizeObserver loop completed with undelivered notifications."。
 * 跟踪构造函数引用以兼容测试中的 `vi.stubGlobal('ResizeObserver', ...)`。
 */
type Callback = (entry?: ResizeObserverEntry) => void

let cachedCtor: typeof ResizeObserver | undefined
let sharedObserver: ResizeObserver | null = null
const callbacks = new Map<Element, Callback>()
const pending = new Map<Element, ResizeObserverEntry>()
let rafId: number | null = null

function cancelPendingFlush() {
  if (rafId != null) {
    if (typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(rafId)
    rafId = null
  }
  pending.clear()
}

function flushPending() {
  rafId = null
  if (pending.size === 0) return
  const batch = Array.from(pending)
  pending.clear()
  for (const [target, entry] of batch) {
    callbacks.get(target)?.(entry)
  }
}

function scheduleFlush() {
  if (rafId != null) return
  if (typeof requestAnimationFrame === 'undefined') {
    flushPending()
    return
  }
  rafId = requestAnimationFrame(flushPending)
}

function ensureObserver(): ResizeObserver | null {
  if (typeof ResizeObserver === 'undefined') return null
  if (cachedCtor !== ResizeObserver) {
    sharedObserver?.disconnect()
    sharedObserver = null
    callbacks.clear()
    cancelPendingFlush()
    cachedCtor = ResizeObserver
  }
  if (!sharedObserver) {
    sharedObserver = new ResizeObserver((entries) => {
      if (!entries || entries.length === 0) {
        for (const cb of callbacks.values()) cb(undefined)
        return
      }
      let queued = false
      for (const entry of entries) {
        if (entry?.target != null) {
          if (callbacks.has(entry.target)) {
            pending.set(entry.target, entry)
            queued = true
          }
        } else {
          // 兼容省略 target 字段的最小测试桩
          for (const cb of callbacks.values()) cb(entry)
        }
      }
      if (queued) scheduleFlush()
    })
  }
  return sharedObserver
}

export function observeResize(target: Element, callback: Callback): () => void {
  const observer = ensureObserver()
  if (!observer) return () => {}
  callbacks.set(target, callback)
  observer.observe(target)
  return () => {
    if (!callbacks.delete(target)) return
    pending.delete(target)
    if (pending.size === 0 && rafId != null) {
      if (typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(rafId)
      rafId = null
    }
    sharedObserver?.unobserve(target)
    if (callbacks.size === 0 && sharedObserver) {
      sharedObserver.disconnect()
      sharedObserver = null
      cancelPendingFlush()
    }
  }
}
