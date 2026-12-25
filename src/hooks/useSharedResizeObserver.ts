/**
 * 共享 ResizeObserver：多个 AnimatedCollapse 等组件共用单个原生 observer，
 * 避免长会话里每展开一个块就分配一个 ResizeObserver 实例。
 * 跟踪构造函数引用以兼容测试中的 `vi.stubGlobal('ResizeObserver', ...)`。
 */
type Callback = (entry?: ResizeObserverEntry) => void

let cachedCtor: typeof ResizeObserver | undefined
let sharedObserver: ResizeObserver | null = null
const callbacks = new Map<Element, Callback>()

function ensureObserver(): ResizeObserver | null {
  if (typeof ResizeObserver === 'undefined') return null
  if (cachedCtor !== ResizeObserver) {
    sharedObserver?.disconnect()
    sharedObserver = null
    callbacks.clear()
    cachedCtor = ResizeObserver
  }
  if (!sharedObserver) {
    sharedObserver = new ResizeObserver((entries) => {
      if (!entries || entries.length === 0) {
        for (const cb of callbacks.values()) cb(undefined)
        return
      }
      for (const entry of entries) {
        if (entry?.target != null) {
          callbacks.get(entry.target)?.(entry)
        } else {
          // 兼容省略 target 字段的最小测试桩
          for (const cb of callbacks.values()) cb(entry)
        }
      }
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
    sharedObserver?.unobserve(target)
    if (callbacks.size === 0 && sharedObserver) {
      sharedObserver.disconnect()
      sharedObserver = null
    }
  }
}
