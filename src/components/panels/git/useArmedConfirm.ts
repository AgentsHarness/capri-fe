import { useCallback, useEffect, useState } from 'react'

/** 两步点击确认状态：首次点击武装目标，windowMs 内再次点击同一目标才执行，超时自动清除。 */
export function useArmedConfirm<T>(windowMs: number) {
  const [armed, setArmed] = useState<{ value: T; at: number } | null>(null)

  useEffect(() => {
    if (!armed) return
    const timer = window.setTimeout(
      () => setArmed((cur) => (cur && cur.at === armed.at ? null : cur)),
      windowMs,
    )
    return () => window.clearTimeout(timer)
  }, [armed, windowMs])

  const clear = useCallback(() => setArmed(null), [])

  const trigger = useCallback(
    (value: T, onConfirm: () => void) => {
      if (armed && armed.value === value && Date.now() - armed.at < windowMs) {
        setArmed(null)
        onConfirm()
      } else {
        setArmed({ value, at: Date.now() })
      }
    },
    [armed, windowMs],
  )

  return { armedValue: armed?.value, clear, trigger }
}
