import { useCallback, useRef, useState } from 'react'

/**
 * WorkspaceBar (sticky top-0 inside the scroll container) is 37px when
 * idle but grows when the tasks bar is open / rows wrap on mobile.
 * The pinned user-prompt header sticks at `top: wsBarH` so it always
 * lands flush below the bar.
 *
 * Callback ref: attaches the observer on mount (and re-attaches if the
 * element is ever remounted), disconnects on unmount — no effect-timing
 * dependency.
 */
export function useWorkspaceBar() {
  const [wsBarH, setWsBarH] = useState(37)
  const wsBarElRef = useRef<HTMLDivElement | null>(null)
  const wsBarRoRef = useRef<ResizeObserver | null>(null)
  const wsBarRafRef = useRef<number | null>(null)
  const workspaceRef = useCallback((el: HTMLDivElement | null) => {
    if (wsBarElRef.current === el) return
    wsBarElRef.current = el
    wsBarRoRef.current?.disconnect()
    wsBarRoRef.current = null
    if (wsBarRafRef.current != null) {
      if (typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(wsBarRafRef.current)
      }
      wsBarRafRef.current = null
    }
    if (!el) return
    const report = (h: number) =>
      setWsBarH((prev) => (Math.abs(prev - h) < 0.5 ? prev : h))
    // Sync first measurement so the very first paint is already correct
    // (e.g. the tasks bar is open when the session loads).
    report(el.getBoundingClientRect().height)
    if (typeof ResizeObserver === 'undefined') return
    let pendingHeight: number | null = null
    const ro = new ResizeObserver((entries) => {
      // Include the gap below the workspace controls in every sticky offset.
      pendingHeight =
        entries[0]?.borderBoxSize?.[0]?.blockSize ??
        el.getBoundingClientRect().height
      if (wsBarRafRef.current != null) return
      if (typeof requestAnimationFrame === 'undefined') {
        report(pendingHeight)
        pendingHeight = null
        return
      }
      wsBarRafRef.current = requestAnimationFrame(() => {
        wsBarRafRef.current = null
        if (pendingHeight != null) {
          const h = pendingHeight
          pendingHeight = null
          report(h)
        }
      })
    })
    wsBarRoRef.current = ro
    ro.observe(el, { box: 'border-box' })
  }, [])
  return { wsBarH, wsBarElRef, workspaceRef }
}
