import { usePane } from '../../../hooks/usePane'
import { useEffect, useState } from 'react'
import { Cpu, MemoryStick, Server } from 'lucide-react'
import type { HostPerformance } from '../../../api/rpc/hosts'
import type { HostInfo } from '../../../api/types'
import { fmtBytes } from '../../../format'
import { Spinner } from '../../ui/Spinner'
import { AgentIcon } from '../../ui/AgentIcon'
import { ModalShell } from './HostActions'

function percent(value: number | null) {
  return value == null ? '—' : `${value.toFixed(1)}%`
}

function memory(bytes: number | null) {
  if (bytes == null) return '—'
  return bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : fmtBytes(bytes)
}

function PerformanceReadings({ data }: { data: HostPerformance }) {
  const ram = data.memoryTotal > 0 ? (data.memoryUsed / data.memoryTotal) * 100 : null
  return (
    <>
      <div className="space-y-3 border-b border-gn-prompt-border px-4 pb-4">
        {[
          { label: 'CPU', Icon: Cpu, value: data.cpuPercent, detail: `${data.logicalCpus} 个逻辑核心`, color: 'bg-gn-cyan' },
          { label: '内存', Icon: MemoryStick, value: ram, detail: ram == null ? '' : `${memory(data.memoryUsed)} / ${memory(data.memoryTotal)}`, color: 'bg-gn-blue' },
        ].map(({ label, Icon, value, detail, color }) => (
          <div key={label}>
            <div className="mb-1.5 flex items-center gap-2">
              <Icon size={14} className="text-gn-muted" aria-hidden />
              <span>{label}</span>
              <span className="text-[11px] text-gn-muted">{detail}</span>
              <span className="ml-auto font-mono font-semibold">{percent(value)}</span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-gn-bg-highlight">
              {value != null && <div className={`h-full rounded-full ${color}`} style={{ width: `${value}%` }} />}
            </div>
          </div>
        ))}
      </div>
      <div className="px-4 py-3">
        <table className="w-full text-right font-mono text-[11px] sm:text-[12px]">
          <thead className="text-gn-muted">
            <tr>
              <th className="pb-1 text-left font-normal">进程</th>
              <th className="pb-1 font-normal">PID</th>
              <th className="pb-1 font-normal">CPU</th>
              <th className="pb-1 font-normal">内存</th>
            </tr>
          </thead>
          <tbody>
            {[data.capri, ...data.agents].map((row) => (
              <tr key={row.pid} className="border-t border-gn-prompt-border/40">
                <th scope="row" className="py-2 pr-1 text-left font-sans font-medium">
                  <span className="inline-flex items-center gap-1.5" title={row.name}>
                    {row === data.capri
                      ? <Server size={14} aria-hidden className="shrink-0 text-gn-fg2" />
                      : <AgentIcon name={row.name} />}
                    <span>{row.name}</span>
                  </span>
                </th>
                <td className="pl-1 text-gn-muted">{row.pid}</td>
                <td className="pl-2">{percent(row.cpuPercent)}</td>
                <td className="whitespace-nowrap pl-2">{memory(row.rss)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {data.agents.length === 0 && <p className="pb-2 text-gn-muted">当前没有运行中的 Agent。</p>}
        <p className="mt-1 text-[11px] leading-relaxed text-gn-muted">
          进程 CPU 以单核为 100%，内存为常驻内存（RSS）。
        </p>
      </div>
    </>
  )
}

function LivePerformance({ hostId }: { hostId: string }) {
  const { transport } = usePane()
  const [data, setData] = useState<HostPerformance>()
  const [error, setError] = useState<string>()
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    let timer: number | undefined
    let request: AbortController | undefined
    const load = async () => {
      const controller = new AbortController()
      request = controller
      try {
        const snapshot = await transport.hostPerformance(hostId, controller.signal)
        if (controller.signal.aborted) return
        setData(snapshot)
        setError(undefined)
        timer = window.setTimeout(load, 3000)
      } catch (e) {
        if (controller.signal.aborted) return
        if (e instanceof TypeError) setError('无法连接到 Host，请检查网络连接。')
        else if (e instanceof Error && e.name === 'TimeoutError') setError('读取性能数据超时。')
        else setError(e instanceof Error ? e.message : '无法读取性能数据。')
      }
    }
    const stop = () => {
      window.clearTimeout(timer)
      request?.abort()
    }
    const onVisibility = () => {
      stop()
      if (!document.hidden) void load()
    }
    onVisibility()
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      stop()
    }
  }, [transport, hostId, attempt])

  if (error) {
    return (
      <div className="px-4 pb-4" role="alert">
        <p className="break-words text-gn-red">{error}</p>
        <button
          type="button"
          className="mt-2 min-h-7 rounded px-2 text-gn-cyan hover:bg-gn-bg-highlight"
          onClick={() => {
            setData(undefined)
            setError(undefined)
            setAttempt((value) => value + 1)
          }}
        >
          重试
        </button>
      </div>
    )
  }
  if (!data) {
    return (
      <div className="flex items-center justify-center gap-2 py-8 text-gn-muted" role="status">
        <Spinner size={13} /> 正在采集性能数据…
      </div>
    )
  }
  return <PerformanceReadings data={data} />
}

export function HostPerformancePanel({ host, onClose }: { host: HostInfo; onClose: () => void }) {
  const { surface } = usePane()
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

  return (
    <ModalShell icon={Cpu} title="性能面板" onClose={onClose}>
      <div className="max-h-[calc(100cqh-7rem)] overflow-y-auto text-[12px] tabular-nums text-gn-fg">
        <div className="flex items-center gap-2 px-4 py-3">
          <span className="truncate font-semibold" title={host.hostId}>{host.hostName || host.hostId}</span>
          {host.hostName && <span className="truncate font-mono text-[11px] text-gn-muted">{host.hostId}</span>}
        </div>
        {host.online ? (
          <LivePerformance hostId={host.hostId} />
        ) : (
          <p className="px-4 pb-4 text-gn-muted" role="status">Host 已离线，重新连接后自动刷新。</p>
        )}
      </div>
    </ModalShell>
  )
}
