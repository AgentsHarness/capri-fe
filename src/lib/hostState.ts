import type { HostInfo } from '../api/types'

export type HostState =
  | 'thinking'
  | 'pending'
  | 'booting'
  | 'idle'

export function hostState(h: HostInfo): HostState | undefined {
  if (!h.online) return undefined
  if (h.booting || h.ready === false) return 'booting'
  if ((h.pendingCount ?? 0) > 0) return 'pending'
  if (h.busy) return 'thinking'
  return 'idle'
}

export type HostSignal = 'error' | 'warning' | 'pending' | 'busy' | 'idle' | 'offline'

export function hostSignal(h: Pick<HostInfo, 'online' | 'busy' | 'pendingCount'>): HostSignal {
  if (!h.online) return 'offline'
  if ((h.pendingCount ?? 0) > 0) return 'pending'
  return h.busy ? 'busy' : 'idle'
}

export function otherHostsSignal(hosts: HostInfo[], currentHostId?: string): HostSignal {
  let signal: HostSignal = 'offline'
  for (const host of hosts) {
    if (host.hostId === currentHostId || !host.online) continue
    const next = hostSignal(host)
    if (next === 'pending') return next
    if (next === 'busy' || signal === 'offline') signal = next
  }
  return signal
}

export function hostSignalLabel(s: HostSignal): string {
  switch (s) {
    case 'error':
      return '错误'
    case 'warning':
      return '警告'
    case 'pending':
      return '待处理'
    case 'busy':
      return '正忙'
    case 'idle':
      return '空闲'
    case 'offline':
      return '离线'
  }
}

/** Human label per state (list secondary line / tooltip). */
export function hostStateLabel(s: HostState | undefined): string | undefined {
  switch (s) {
    case 'thinking':
      return '思考中'
    case 'pending':
      return '待处理'
    case 'booting':
      return '启动中'
    case 'idle':
      return '空闲'
    default:
      return undefined
  }
}

export function hostTime(stamp: number) {
  if (!stamp || stamp < 0) return '时间未知'
  const date = new Date(stamp)
  const time = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  return date.toDateString() === new Date().toDateString() ? time : `${date.getMonth() + 1}/${date.getDate()} ${time}`
}
