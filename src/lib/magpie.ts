import type { MagpieWindow } from '../api/types/session.magpie.generated'

const number = new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 2 })
export const formatAmount = number.format

export function magpieTime(value?: string) {
  if (!value || !Number.isFinite(Date.parse(value))) return ''
  return new Date(value).toLocaleString('zh-CN', {
    month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false,
  })
}

// Magpie uses percentages for used/remaining even on credit windows.
// An omitted amount can be an exact zero when no credits have been spent.
export function quotaWindow(window: MagpieWindow) {
  const { remaining, used, amount, limit, unit, display } = window
  let percent = remaining
  if (percent == null && used != null) percent = 100 - used
  if (percent == null && amount != null && limit != null && limit > 0) percent = 100 * (1 - amount / limit)
  const available = percent == null ? undefined : Math.max(0, Math.min(100, percent))
  const spent = amount ?? (limit != null && available != null ? limit * (100 - available) / 100 : undefined)
  const label = unit === 'credits' ? '积分' : unit ?? ''
  const detail = limit != null && spent != null
    ? '剩余 ' + formatAmount(Math.max(0, limit - spent)) + ' / ' + formatAmount(limit) + ' ' + label
    : display
  return { available, detail, reset: magpieTime(window.resetsAt) }
}
