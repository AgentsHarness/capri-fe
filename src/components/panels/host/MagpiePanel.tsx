import { usePane } from '../../../hooks/usePane'
import { useEffect, useState } from 'react'
import { Gauge } from 'lucide-react'
import { MagpiePeriodValues, type MagpieMode, type MagpiePeriod, type MagpieQuota, type MagpieSnapshot, type MagpieUsage, type MagpieWindow } from '../../../api/types/session.magpie.generated'
import { formatAmount, magpieTime, quotaWindow } from '../../../lib/magpie'
import { ModalShell } from './ModalShell'

const periods = { today: '今天', '7d': '近 7 天', '30d': '近 30 天' }
const windowNames: Record<string, string> = {
  '5 hours': '5 小时', '7 days': '7 天', 'Total credits': '总积分', 'Extra credits': '额外积分',
  'Add-on credits': '加购积分', Credits: '基础积分',
}

function QuotaLine({ item }: { item: MagpieWindow }) {
  const { available, detail, reset } = quotaWindow(item)
  return (
    <div className="mt-2 space-y-1">
      <div className="flex flex-wrap items-baseline gap-x-2 text-[11px] text-gn-muted">
        <span>{Object.hasOwn(windowNames, item.name) ? windowNames[item.name] : item.name}</span>
        {reset && <span>{reset} 重置</span>}
        {available != null && <span className="ml-auto text-[12px] font-medium tabular-nums text-gn-fg">剩余 {formatAmount(available)}%</span>}
      </div>
      {available != null && (
        <div className="h-1.5 overflow-hidden rounded-full bg-gn-bg-highlight">
          <div className={available <= 10 ? 'h-full bg-gn-red' : 'h-full bg-gn-cyan'} style={{ width: available + '%' }} />
        </div>
      )}
      {detail && <p className="text-right text-[11px] tabular-nums text-gn-muted">{detail}</p>}
    </div>
  )
}

function Account({ row, period }: { row: MagpieQuota; period?: MagpiePeriod }) {
  const primary = row.windows?.filter(item => item.name === 'Total credits') ?? []
  const rest = row.windows?.filter(item => item.name !== 'Total credits') ?? []
  const expires = magpieTime(row.until)
  return (
    <li className="border-t border-gn-prompt-border/60 py-3">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
        <strong className="break-all font-semibold">{row.name || row.provider}</strong>
        <span className="break-all text-[11px] text-gn-muted">{[row.alias, row.plan].filter(Boolean).join(' · ')}</span>
        {row.balance && <span className="ml-auto font-semibold tabular-nums">余额 {row.balance}</span>}
      </div>
      {(primary.length ? primary : rest).map((item, i) => <QuotaLine key={i} item={item} />)}
      {primary.length > 0 && rest.length > 0 && (
        <details className="mt-1.5">
          <summary className="cursor-pointer text-[11px] text-gn-muted">积分明细</summary>
          {rest.map((item, i) => <QuotaLine key={i} item={item} />)}
        </details>
      )}
      {(row.unavailable || (!row.balance && !row.windows?.length)) && <p className="mt-1 text-gn-muted">暂时无法获取额度</p>}
      {period && row.usage && (
        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[11px] tabular-nums text-gn-fg2">
          <span>{periods[period]}请求 {formatAmount(row.usage.calls)} 次</span>
          <span>输入 {formatAmount(row.usage.input)} Token</span>
          <span>输出 {formatAmount(row.usage.output)} Token</span>
          {row.usage.credits != null && <span>消耗 {formatAmount(row.usage.credits)} 积分</span>}
          {row.usage.errors > 0 && <span>失败 {formatAmount(row.usage.errors)} 次</span>}
        </div>
      )}
      <div className="mt-1 flex flex-wrap gap-x-3 text-[10px] text-gn-muted">
        {row.readAt && <span>{row.stale ? '上次读数' : '更新于'} {magpieTime(row.readAt)}</span>}
        {expires && <span>{expires} 到期</span>}
      </div>
    </li>
  )
}

function Usage({ usage }: { usage: MagpieUsage }) {
  const [group, setGroup] = useState('providers')
  const groups = [
    { key: 'providers', title: '服务商', rows: usage.providers },
    { key: 'models', title: '模型', rows: usage.models },
    { key: 'agents', title: 'Agent', rows: usage.agents },
    { key: 'series', title: usage.period === 'today' ? '每小时' : '每天', rows: usage.series },
  ].filter(item => item.rows?.length)
  const active = groups.find(item => item.key === group) ?? groups[0]
  return (
    <section className="mb-3">
      <dl className="grid grid-cols-3 gap-x-2 gap-y-2.5 pb-2 tabular-nums">
        {[
          ['请求', usage.calls], ['输入 Token', usage.input], ['输出 Token', usage.output],
          ['缓存读取', usage.cache_read], ['缓存写入', usage.cache_write], ['推理 Token', usage.reasoning],
        ].map(([name, value]) => (
          <div key={name}>
            <dt className="text-[11px] text-gn-muted">{name}</dt>
            <dd className="break-all text-[13px] font-semibold">{formatAmount(Number(value))}</dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap gap-x-3 text-[11px] text-gn-muted">
        {usage.sessionCount != null && <span>{formatAmount(usage.sessionCount)} 个会话</span>}
        <span>失败 {formatAmount(usage.errors)} 次</span>
        {!!usage.retried && <span>重试 {formatAmount(usage.retried)} 次</span>}
        {!!usage.canceled && <span>取消 {formatAmount(usage.canceled)} 次</span>}
        {usage.cost != null && <span>预估费用 {usage.cost.toLocaleString('zh-CN', { maximumFractionDigits: 4 })}</span>}
        {usage.unpriced > 0 && <span>{usage.unpriced} 次未计价</span>}
        {usage.credits != null && <span>消耗 {formatAmount(usage.credits)} 积分</span>}
      </div>
      {active && (
        <details className="mt-2">
          <summary className="cursor-pointer text-gn-cyan">用量明细</summary>
          <div className="mt-1 max-h-64 overflow-auto overscroll-contain">
          <table className="w-full text-right text-[11px] tabular-nums">
            <thead className="sticky top-0 bg-(--codex-surface,var(--color-gn-bg-base)) text-gn-muted">
              <tr>
                <th className="text-left">
                  <select aria-label="用量分组" className="bg-(--codex-surface,var(--color-gn-bg-base)) py-1" value={active.key} onChange={e => setGroup(e.target.value)}>
                    {groups.map(group => <option key={group.key} value={group.key}>{group.title}</option>)}
                  </select>
                </th>
                <th>请求</th><th>输入</th><th>输出</th>
              </tr>
            </thead>
            <tbody>
              {active.rows?.map((row, i) => (
                <tr key={i} className="border-t border-gn-prompt-border/40">
                  <td className="max-w-40 break-words py-1 text-left">{row.model || row.name || row.provider || row.label}</td>
                  <td className="pl-2">{formatAmount(row.calls)}</td>
                  <td className="pl-2">{formatAmount(row.input)}</td>
                  <td className="pl-2">{formatAmount(row.output)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          </div>
        </details>
      )}
    </section>
  )
}

export function MagpiePanel({ hostId }: { hostId?: string }) {
  const { surface, transport, useUiStore } = usePane()
  const close = useUiStore(s => s.closeOverlay)
  const [query, setQuery] = useState<{ period: MagpiePeriod; mode: MagpieMode }>({ period: 'today', mode: 'open' })
  const { period } = query
  const [data, setData] = useState<MagpieSnapshot>()
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!surface.ownsKeys(event)) return
      if (event.key !== 'Escape' || event.isComposing) return
      event.stopPropagation()
      event.preventDefault()
      close('magpie')
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [surface, close])
  useEffect(() => {
    if (!hostId) return
    const controller = new AbortController()
    const { signal } = controller
    let timer: ReturnType<typeof setTimeout>
    let delay = 500
    const deadline = Date.now() + 25_000
    setLoading(true)
    setError('')
    async function load(id: string, mode: MagpieMode) {
      try {
        const snapshot = await transport.magpieUsage(id, query.period, signal, mode)
        if (signal.aborted) return
        setData(snapshot)
        if (!snapshot.refreshing) return
        if (Date.now() >= deadline) {
          setError('额度更新超时，请稍后刷新。')
          return
        }
        // Only observe the Host's existing refresh, never restart it on a timer.
        timer = setTimeout(() => void load(id, 'read'), delay)
        delay = Math.min(delay * 2, 3000)
      } catch (err) {
        if (!signal.aborted) setError(err instanceof Error ? err.message : '读取 Magpie 失败')
      } finally {
        if (!signal.aborted) setLoading(false)
      }
    }
    void load(hostId, query.mode)
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [transport, hostId, query])
  const refreshing = data?.refreshing && !error
  return (
    <ModalShell icon={Gauge} title="Magpie 额度与用量" onClose={() => close('magpie')}
      refresh={{ loading, disabled: !hostId, onClick: () => setQuery({ period, mode: 'refresh' }) }}>
      <div className="max-h-[min(76cqh,calc(100cqh-120px))] overflow-y-auto overscroll-contain px-4 pb-2 text-[12px] text-gn-fg" aria-busy={loading}>
        <div className="gn-filters sticky top-0 z-10 flex flex-wrap items-center gap-1 bg-(--codex-surface,var(--color-gn-bg-base)) py-2">
          {MagpiePeriodValues.map(p => (
            <button type="button" key={p} aria-pressed={p === period}
              onClick={() => { if (p !== period) setQuery({ period: p, mode: data ? 'read' : 'open' }) }}
              className="min-h-8 rounded px-2 text-gn-muted hover:text-gn-fg aria-pressed:bg-gn-bg-highlight aria-pressed:text-gn-fg">
              {periods[p]}
            </button>
          ))}
        </div>
        {!hostId && <p className="pb-3 text-gn-muted">请先连接 Host。</p>}
        {loading && data?.usage?.period !== period && <p role="status" className="pb-3 text-gn-muted">正在读取 Magpie…</p>}
        {error && <p role="alert" className="pb-3 text-gn-red">{error}</p>}
        {data?.usage?.period === period && <Usage usage={data.usage} />}
        {!loading && !error && data?.usageError && <p role="alert" className="mb-3 text-gn-red">用量 · {data.usageError}</p>}
        {data && <h3 className="pb-1 text-[11px] text-gn-muted">当前额度{refreshing && <span role="status"> · 更新中…</span>}</h3>}
        {!loading && !error && data?.quotaError && <p role="alert" className="mb-3 text-gn-red">额度 · {data.quotaError}</p>}
        {data && !refreshing && !error && !data.quotaError && data.quotas.length === 0 && <p className="pb-3 text-gn-muted">暂无可查询的账号。</p>}
        <ul>{data?.quotas.map((row, i) => <Account key={row.provider + i} row={row} period={data.usage?.period === period ? period : undefined} />)}</ul>
      </div>
    </ModalShell>
  )
}
