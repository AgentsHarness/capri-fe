import { usePane } from '../../../hooks/usePane'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Activity, MessageSquare, RefreshCw, Server, X } from 'lucide-react'
import { Spinner } from '../../ui/Spinner'
import type { HubRelayStats, SubscriberRow } from '../../../api/types'
import { describeUserAgent, fmtConnectedFor, shortenIP } from '../../../lib/subscriberFormat'

/**
 * 在线订阅者详情（顶栏那个数字点开的面板）。
 *
 * hub 的 `subscribers_changed` 只带条数；每个订阅者是谁、从哪来、在看哪个
 * 会话，只有 GET /api/subscribers 答得了（admin-only）。面板打开时拉一次
 * 快照，之后按 hub 推来的数字变化跟进刷新——数字没变就不重拉，切会话
 * 这类台账更新靠定时轮询兜底（订阅者面板不是实时视图，5 秒够用）。
 */

/** 台账刷新间隔：会话/地址变化不推事件，只能轮询。 */
const POLL_MS = 5000

/** 会话行显示：标题 > 短 id；会话来自白名单时用它带的 host 名。 */
function sessionLabel(sessionId: string, titles: Map<string, string>): string {
  const title = titles.get(sessionId)
  if (title) return title
  return sessionId.length > 12 ? `${sessionId.slice(0, 12)}…` : sessionId
}

export function SubscribersPanel({ onClose }: { onClose: () => void }) {
  const { surface, transport, useChatStore } = usePane()
  const mode = useChatStore((s) => s.mode)
  const feSubscribers = useChatStore((s) => s.feSubscribers)
  const selfId = useChatStore((s) => s.feSubscriberId)
  const sessions = useChatStore((s) => s.sessions)
  const workspaces = useChatStore((s) => s.workspaces)
  const hosts = useChatStore((s) => s.hosts)
  const [rows, setRows] = useState<SubscriberRow[] | null>(null)
  const [relayStats, setRelayStats] = useState<HubRelayStats | null>(null)
  const [error, setError] = useState<string>()
  const [loading, setLoading] = useState(false)

  const load = useCallback(async () => {
    if (mode !== 'hub') return
    setLoading(true)
    try {
      const [nextRows, hubStats] = await Promise.all([
        transport.listSubscribers(),
        transport.hubStats().catch(() => null),
      ])
      setRows(nextRows)
      setRelayStats(hubStats?.relay ?? null)
      setError(undefined)
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(false)
    }
  }, [transport, mode])

  useEffect(() => {
    void load()
  }, [load])

  // 数字变了 = 有人连上/离开，立刻跟进（首帧由上面那条 load 负责，这里
  // 只响应之后的变化）；数字稳定时按 POLL_MS 兜底——切会话、改订阅 host
  // 都不会推事件。
  const seenCount = useRef<number | undefined>(undefined)
  useEffect(() => {
    if (feSubscribers === undefined) return
    if (seenCount.current === undefined) {
      seenCount.current = feSubscribers
      return
    }
    if (seenCount.current === feSubscribers) return
    seenCount.current = feSubscribers
    void load()
  }, [feSubscribers, load])

  useEffect(() => {
    if (mode !== 'hub') return
    const t = setInterval(() => void load(), POLL_MS)
    return () => clearInterval(t)
  }, [mode, load])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!surface.ownsKeys(e)) return
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [surface, onClose])

  // 会话标题：侧栏已有会话列表 → 直接查；历史里没有的（别的页在看很久
  // 以前的会话）就显示 id 前缀。
  const titles = useMemo(() => {
    const map = new Map<string, string>()
    for (const s of sessions) if (s.title) map.set(s.sessionId, s.title)
    for (const g of workspaces) {
      for (const s of g.sessions) if (s.title && !map.has(s.sessionId)) map.set(s.sessionId, s.title)
    }
    return map
  }, [sessions, workspaces])

  const hostName = useMemo(() => {
    const map = new Map<string, string>()
    for (const h of hosts) map.set(h.hostId, h.hostName || h.hostId)
    return map
  }, [hosts])

  const now = Date.now()

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center gn-modal-dim p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="在线订阅者"
        className="gn-modal-panel my-auto flex max-h-[85cqh] w-full min-w-0 max-w-3xl flex-col select-text touch-pan-y"
        onMouseDown={(e) => e.stopPropagation()}
      >
        <header className="gn-modal-header">
          <span className="shrink-0 text-[14px] font-bold text-gn-fg">在线订阅者</span>
          <span className="truncate text-[12px] tabular-nums text-gn-muted">
            {rows?.length ?? feSubscribers ?? 0} 个连接
          </span>
          <button
            type="button"
            disabled={loading}
            onClick={() => void load()}
            className="ml-auto inline-flex min-h-8 shrink-0 items-center gap-1.5 rounded px-2 text-[12px] text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg disabled:opacity-50"
            title="重新读取订阅者名单"
          >
            {loading ? (
              <Spinner size={14} />
            ) : (
              <RefreshCw size={14} aria-hidden />
            )}
            <span className="max-[23rem]:sr-only">刷新</span>
          </button>
          <button
            type="button"
            className="grid size-8 shrink-0 place-items-center rounded text-gn-muted hover:bg-gn-bg-highlight hover:text-gn-fg"
            onClick={onClose}
            aria-label="关闭订阅者面板"
            title="关闭 (Esc)"
          >
            <X size={16} aria-hidden />
          </button>
        </header>

        <div className="min-h-0 overflow-y-auto overscroll-contain text-[13px] text-gn-fg">
          {error && <div role="alert" className="px-4 py-3 text-gn-red wrap-anywhere sm:px-5">{error}</div>}
          {!error && rows == null && (
            <div role="status" className="flex items-center justify-center gap-2 py-10 text-gn-muted">
              <Spinner size={14} />加载订阅者…
            </div>
          )}
          {!error && rows?.length === 0 && (
            <div className="py-10 text-center text-gn-muted">当前没有在线订阅者。</div>
          )}
          {rows && rows.length > 0 && (
            <div className="px-4 sm:px-5">
              <table className="w-full table-fixed border-separate border-spacing-0 text-left max-sm:block">
                <thead className="sticky top-0 bg-(--codex-surface,var(--color-gn-bg-base)) text-[12px] text-gn-muted max-sm:sr-only">
                  <tr className="*:border-b *:border-gn-prompt-border *:py-2.5 *:font-medium">
                    <th scope="col" className="w-[23%]">订阅者</th>
                    <th scope="col" className="w-[28%]">设备与地址</th>
                    <th scope="col">正在查看</th>
                    <th scope="col" className="w-28 text-right">已连接</th>
                  </tr>
                </thead>
                <tbody className="max-sm:block">
                  {rows.map(row => (
                    <tr
                      key={row.id}
                      data-subscriber-id={row.id}
                      className="max-sm:grid max-sm:grid-cols-[minmax(0,1fr)_auto] max-sm:items-center max-sm:gap-x-2 max-sm:gap-y-1.5 max-sm:py-3 max-sm:not-last:border-b max-sm:border-gn-prompt-border sm:*:py-3 sm:not-last:*:border-b sm:*:border-gn-prompt-border/60"
                    >
                      <td className="min-w-0 sm:pr-3">
                        <SubscriberIdentity row={row} current={row.id === selfId} />
                      </td>
                      <td className="max-sm:col-span-2 sm:pr-3">
                        <div className="max-sm:flex max-sm:flex-wrap max-sm:items-center max-sm:gap-x-3 sm:space-y-0.5">
                          <span className="block truncate" title={row.userAgent}>{describeUserAgent(row.userAgent)}</span>
                          <span className="block truncate font-mono text-[12px] text-gn-muted" title={row.ip}>{shortenIP(row.ip)}</span>
                        </div>
                      </td>
                      <td className="max-sm:col-span-2 max-sm:empty:hidden sm:empty:before:content-['—']">
                        {row.sessionId && (
                          <div className="flex items-center gap-1.5">
                            <MessageSquare size={13} aria-hidden className="shrink-0 text-gn-muted sm:hidden" />
                            <span className="truncate" title={row.sessionId}>{sessionLabel(row.sessionId, titles)}</span>
                          </div>
                        )}
                        {row.hostId && (
                          <div className="mt-0.5 flex items-center gap-1.5 text-[12px] text-gn-muted">
                            <Server size={13} aria-hidden className="shrink-0" />
                            <span className="truncate" title={row.hostId}>{hostName.get(row.hostId) || row.hostId}</span>
                          </div>
                        )}
                      </td>
                      <td className="col-start-2 row-start-1 text-right tabular-nums text-gn-fg2 max-sm:text-[12px]">
                        {fmtConnectedFor(now - row.connectedAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {relayStats && <RelaySummary stats={relayStats} />}
        </div>
      </div>
    </div>
  )
}

function SubscriberIdentity({ row, current }: { row: SubscriberRow; current: boolean }) {
  return (
    <div className="flex items-center gap-1.5">
      {row.role === 'guest' ? (
        <>
          <span className="shrink-0 rounded-md bg-gn-cyan/10 px-1.5 py-0.5 text-[12px] text-gn-cyan">访客</span>
          <span className="truncate font-medium" title={row.guestId}>{row.guestLabel || row.guestId || '未知令牌'}</span>
        </>
      ) : row.role === 'user' ? (
        <>
          <span className="shrink-0 rounded-md bg-gn-purple/10 px-1.5 py-0.5 text-[12px] text-gn-purple">用户</span>
          <span className="truncate font-medium" title={row.userId}>{row.userLabel || row.userId || '未知用户'}</span>
        </>
      ) : (
        <span className="shrink-0 rounded-md bg-gn-bg-highlight px-1.5 py-0.5 text-[12px] text-gn-fg2">管理员</span>
      )}
      {current && <span className="shrink-0 text-[12px] text-gn-green" title="当前这个页面">本页</span>}
    </div>
  )
}

function RelaySummary({ stats }: { stats: HubRelayStats }) {
  const samples = stats.percentileSamples
  const percentile = (ms: number) => {
    if (!(samples ?? stats.requests) || ms == null) return '—'
    return samples == null ? `≤${ms}ms` : `${ms}ms`
  }
  const metrics = [
    { label: '请求数', value: stats.requests ?? 0 },
    { label: '进行中', value: stats.inflight ?? 0 },
    { label: '错误', value: stats.errors ?? 0, alert: !!stats.errors },
    { label: '累计平均', value: stats.requests && stats.avgMs != null ? `${stats.avgMs}ms` : '—' },
    { label: 'P50', value: percentile(stats.p50Ms) },
    { label: 'P95', value: percentile(stats.p95Ms) },
    { label: 'P99', value: percentile(stats.p99Ms) },
  ]
  return (
    <footer className="grid grid-cols-4 items-center gap-x-2 gap-y-3 border-t border-gn-prompt-border bg-gn-bg-hover/40 px-4 py-3 text-[12px] text-gn-muted sm:grid-cols-8 sm:px-5">
      <span className="flex flex-col gap-1 font-medium tracking-wide">
        <Activity size={16} aria-hidden />RELAY
      </span>
      <dl className="contents" aria-label="中继统计">
        {metrics.map(metric => (
          <div key={metric.label}>
            <dt>{metric.label}</dt>
            <dd className={`mt-0.5 font-medium tabular-nums wrap-anywhere ${metric.alert ? 'text-gn-red' : 'text-gn-fg'}`}>
              {metric.value}
            </dd>
          </div>
        ))}
      </dl>
      {samples != null && samples > 0 && (
        <p className="col-span-full sm:text-right">分位数取最近 {samples} 次已结束的中继请求</p>
      )}
    </footer>
  )
}
