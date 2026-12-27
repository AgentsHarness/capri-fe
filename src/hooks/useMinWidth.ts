import { useContext, useEffect, useState } from 'react'
import { PaneContext, surfaceFor } from './usePane'

/**
 * 宽度是否 ≥ px（响应 resize / 旋屏）。分屏默认按窗格判定，整页弹窗可指定 viewport。
 * jsdom 等没有 matchMedia 的环境按 false 处理，由调用方决定降级行为。
 */
export function useMinWidth(px: number, scope: 'pane' | 'viewport' = 'pane'): boolean {
  const { paneScope, compactPane } = useContext(PaneContext)
  const query = `(min-width: ${px}px)`
  const read = () =>
    typeof window !== 'undefined' &&
    !!window.matchMedia &&
    window.matchMedia(query).matches

  const [matches, setMatches] = useState(read)

  useEffect(() => {
    const root = surfaceFor(paneScope).root
    if (scope === 'pane' && compactPane && root) {
      const update = () => setMatches(root.clientWidth >= px)
      update()
      if (typeof ResizeObserver === 'undefined') return
      let frame: number | null = null
      const schedule = () => {
        if (frame != null) return
        if (typeof requestAnimationFrame === 'undefined') {
          update()
          return
        }
        frame = requestAnimationFrame(() => {
          frame = null
          update()
        })
      }
      const observer = new ResizeObserver(schedule)
      observer.observe(root)
      return () => {
        observer.disconnect()
        if (frame != null && typeof cancelAnimationFrame !== 'undefined') {
          cancelAnimationFrame(frame)
        }
      }
    }
    if (typeof window === 'undefined' || !window.matchMedia) return
    const mq = window.matchMedia(query)
    const apply = () => setMatches(mq.matches)
    apply()
    mq.addEventListener?.('change', apply)
    return () => mq.removeEventListener?.('change', apply)
  }, [query, px, paneScope, compactPane, scope])

  return matches
}
