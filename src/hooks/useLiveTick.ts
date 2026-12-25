import { useEffect, useState } from 'react'
import { useDocumentVisible } from './useDocumentVisible'

/** Re-render every second while a running subagent is open (live elapsed). */
export function useLiveTick(active: boolean): number {
  const visible = useDocumentVisible()
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active || !visible) return
    setNow(Date.now())
    const t = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(t)
  }, [active, visible])
  return now
}
