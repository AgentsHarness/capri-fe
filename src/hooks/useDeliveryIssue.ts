import { useEffect, useState } from 'react'
import type { Delivery } from '../store/chat/localPrompts'

const DELIVERY_WARNING_DELAY_MS = 10_000

export function useDeliveryIssue(delivery: Delivery | undefined, sentAt?: number) {
  const [mountedAt] = useState(Date.now)
  const [now, setNow] = useState(mountedAt)
  const deadline = (sentAt ?? mountedAt) + DELIVERY_WARNING_DELAY_MS
  const waiting = delivery === 'unknown' && now < deadline
  useEffect(() => {
    if (!waiting) return
    const timer = setTimeout(() => setNow(deadline), deadline - Date.now())
    return () => clearTimeout(timer)
  }, [waiting, deadline])
  if (delivery === 'not_delivered' || (delivery === 'unknown' && !waiting)) return delivery
}
