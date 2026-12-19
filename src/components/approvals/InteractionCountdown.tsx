import { Timer } from 'lucide-react'
import type { PendingReq } from '../../api/types'
import { useRemainingSeconds } from '../../hooks/useRemainingSeconds'
import { deadlineOf } from '../../store/chat/pending'

export function CountdownLabel({ total, label = '' }: { total?: number, label?: string }) {
  if (total == null) return null
  const hours = Math.floor(total / 3600)
  const minutes = String(Math.floor(total / 60) % 60).padStart(hours ? 2 : 1, '0')
  const seconds = String(total % 60).padStart(2, '0')
  const time = (hours ? hours + ':' : '') + minutes + ':' + seconds
  return (
    <span role="status" aria-live="off" className={`inline-flex shrink-0 items-center gap-1 whitespace-nowrap font-mono text-[11px] tabular-nums ${total <= 60 ? 'text-gn-warning' : 'text-gn-muted'}`}>
      <Timer size={12} aria-hidden />
      <span>{total === 0 ? label + '已超时' : label ? label + '倒计时 ' + time : time}</span>
    </span>
  )
}

export function InteractionCountdown(props: { request: PendingReq } | { deadline?: number }) {
  const total = useRemainingSeconds('request' in props ? deadlineOf(props.request) : props.deadline)
  return <CountdownLabel total={total} />
}
