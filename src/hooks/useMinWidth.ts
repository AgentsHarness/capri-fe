import { useContext, useEffect, useState } from 'react'
import { PaneContext, surfaceFor } from './usePane'

/**
 * 视口宽度是否 ≥ px（响应 resize / 旋屏）。
 * jsdom 等没有 matchMedia 的环境按 false 处理，由调用方决定降级行为。
 */
export function useMinWidth(px: number): boolean {
  const { paneScope, compactPane } = useContext(PaneContext)
  const query = `(min-width: ${px}px)`
  const read = () =>
    typeof window !== 'undefined' &&
    !!window.matchMedia &&
    window.matchMedia(query).matches

  const [matches, setMatches] = useState(read)

  useEffect(() => {
    const root = surfaceFor(paneScope).root
    if (compactPane && root) {
      const update = () => setMatches(root.clientWidth >= px)
      update()
      const observer = new ResizeObserver(update)
      observer.observe(root)
      return () => observer.disconnect()
    }
    if (typeof window === 'undefined' || !window.matchMedia) return
    const mq = window.matchMedia(query)
    const apply = () => setMatches(mq.matches)
    apply()
    mq.addEventListener?.('change', apply)
    return () => mq.removeEventListener?.('change', apply)
  }, [query, px, paneScope, compactPane])

  return matches
}
