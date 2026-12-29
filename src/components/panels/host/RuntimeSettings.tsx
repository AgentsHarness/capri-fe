import { usePane } from '../../../hooks/usePane'
import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react'
import { Cpu, RefreshCw, Search } from 'lucide-react'
import { detectRuntime, runtimeStatus, type DetectTarget, type HostConfig, type RuntimeStatus, type RuntimeUpdate } from '../../../api/hostSettings'
import { Spinner } from '../../ui/Spinner'
import { AgentIcon } from '../../ui/AgentIcon'

import { runtimeBinaries as runtimes } from '../../../api/runtimeBinaries'

const fieldClass = 'min-w-0 flex-1 rounded border border-gn-prompt-border bg-gn-bg-base px-3 py-1.5 text-[13px] font-mono text-gn-fg outline-none focus:border-gn-cyan'
const buttonClass = 'flex shrink-0 items-center gap-1 rounded border border-gn-prompt-border px-3 py-1.5 text-[12px] text-gn-fg hover:bg-gn-bg-highlight disabled:opacity-50'

interface Props {
  revision: number
  config: HostConfig
  setConfig: Dispatch<SetStateAction<HostConfig>>
  environment: string[]
  waitingForRestart?: string
  onRestart: () => void
  onRuntimeStatus?: (status: RuntimeStatus) => void
  onApply?: (update: RuntimeUpdate) => Promise<void>
  saving: boolean
}

export function RuntimeSettings({ revision, config, setConfig, environment, waitingForRestart, onRestart, onRuntimeStatus, onApply, saving }: Props) {
  const { transport } = usePane()
  const [detecting, setDetecting] = useState<DetectTarget>()
  const [error, setError] = useState<{ target: string; message: string }>()
  const [status, setStatus] = useState<RuntimeStatus>()
  const [statusError, setStatusError] = useState('')
  const request = useRef<AbortController | undefined>(undefined)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [refreshing, setRefreshing] = useState(false)

  const read = useCallback(async function read(refresh = false) {
    clearTimeout(timer.current)
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    const { signal } = controller
    setRefreshing(refresh)
    try {
      const next = await runtimeStatus(signal, refresh, transport)
      if (signal.aborted) return
      onRuntimeStatus?.(next)
      setStatus(next)
      setStatusError('')
      if (waitingForRestart && next.instanceId && next.instanceId !== waitingForRestart) {
        onRestart()
        return
      }
    } catch (e) {
      if (signal.aborted) return
      setStatus(undefined)
      setStatusError('读取运行时失败，请检查 Host 连接。' + (e instanceof Error ? e.message : String(e)))
    } finally {
      if (!signal.aborted) setRefreshing(false)
    }
    if (waitingForRestart) timer.current = setTimeout(() => void read(), 3000)
  }, [transport, waitingForRestart, onRestart, onRuntimeStatus])

  useEffect(() => {
    void read()
    return () => {
      request.current?.abort()
      clearTimeout(timer.current)
    }
  }, [read, revision])

  async function apply(target: DetectTarget | 'all', enabled?: boolean) {
    setError(undefined)
    try {
      if (target === 'all') {
        setRefreshing(true)
        if (onApply) await onApply({ detect_runtimes: true })
        else await read(true)
      } else if (enabled !== undefined) {
        await onApply?.({ runtime_enabled: { [target]: enabled } })
      } else {
        setDetecting(target)
        if (onApply && target !== 'pi_approval_extension') return await onApply(target)
        const path = await detectRuntime(target, transport)
        const key = target === 'pi_approval_extension' ? target : target + '_bin'
        setConfig(current => ({ ...current, [key]: path }))
      }
    } catch (e) {
      setError({ target, message: e instanceof Error ? e.message : String(e) })
    } finally {
      setDetecting(undefined)
      setRefreshing(false)
    }
  }

  function feedback(target: string) {
    return error?.target === target && <p role="alert" className="mt-1 text-[12px] text-gn-red">{error.message}</p>
  }

  function detectButton(target: DetectTarget, text = '探测') {
    return (
      <button type="button" className={buttonClass} disabled={!!detecting || refreshing} onClick={() => void apply(target)}
        aria-label={target === 'pi_approval_extension' ? text : '探测 ' + target}>
        {detecting === target ? <Spinner size={13} /> : <Search size={13} />}
        {text}
      </button>
    )
  }

  const enabled = runtimes.filter(({ id }) => config.runtime_enabled?.[id] !== false)
  const preferred = enabled.find(({ id }) => id === config.default_runtime)?.id
  const pi = status?.runtimes.find(row => row.id === 'pi')
  return (
    <fieldset id="runtimes" disabled={saving} className="min-w-0 space-y-4">
      <div className="flex items-center gap-2 border-b border-gn-prompt-border pb-3">
        <Cpu size={16} className="text-gn-magenta" />
        <h2 className="flex-1 text-[14px] font-medium text-gn-fg">Agent 运行时</h2>
        <button type="button" className={buttonClass} disabled={refreshing || !!detecting} onClick={() => void apply('all')}>
          <RefreshCw size={13} className={refreshing ? 'animate-spin' : ''} />刷新能力
        </button>
      </div>
      <div className="space-y-1.5 text-[12px] text-gn-muted">
        <label className="flex items-center gap-3">
          默认运行时
          {preferred && <AgentIcon id={preferred} />}
          <select value={preferred ?? ''} className={fieldClass}
            onChange={e => setConfig({ ...config, default_runtime: e.target.value })}>
            <option value="">自动选择</option>
            {enabled.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        {onApply && <p>开关和探测结果自动保存。手动修改路径或默认运行时后，请点「保存」。</p>}
        {feedback('all')}
        {status && <p role="status" className={onApply && status.defaultRuntimeId ? 'sr-only' : undefined}>当前 Host 默认运行时为 {status.defaultRuntimeId && <AgentIcon id={status.defaultRuntimeId} />} {status.runtimes.find(row => row.id === status.defaultRuntimeId)?.name || '无可用项'}。</p>}
        {environment.length > 0 && <p className="break-words text-gn-yellow">环境变量优先于文件配置：{environment.join('、')}</p>}
        {statusError && <p role="alert" className="text-gn-yellow">{statusError}</p>}
      </div>
      <div className="divide-y divide-gn-prompt-border border-y border-gn-prompt-border">
        {runtimes.map(({ id, name }) => {
          const key = `${id}_bin` as const
          const installed = status?.installed?.[id] ?? status?.runtimes.find(row => row.id === id)?.available
          const on = config.runtime_enabled?.[id] !== false
          return (
            <div key={id} className="py-4">
              <div className="mb-2 flex flex-wrap items-center gap-3">
                <label className="flex items-center font-medium" htmlFor={key}>
                  <AgentIcon id={id} />{name}<span className="sr-only">可执行文件 ({key})</span>
                </label>
                {status && <span className={'ml-auto flex items-center gap-1.5 text-[12px] ' + (installed ? 'text-gn-green' : 'text-gn-muted')}>
                  <span className="size-1.5 rounded-full bg-current" />
                  {installed ? '当前可用' : '当前不可用'}{on && status.defaultRuntimeId === id && ' · 默认'}
                </span>}
                {onApply && <input type="checkbox" role="switch" aria-label={'启用 ' + name} checked={on}
                  className={status ? undefined : 'ml-auto'} disabled={!!detecting || refreshing}
                  onChange={event => void apply(id, event.target.checked)} />}
              </div>
              <div className="flex gap-2">
                <input id={key} value={config[key] ?? ''} disabled={detecting === id}
                  onChange={e => setConfig({ ...config, [key]: e.target.value })}
                  placeholder={'自动查找 ' + id} className={fieldClass} />
                {detectButton(id)}
              </div>
              {feedback(id)}
            </div>
          )
        })}
      </div>
      <details className="space-y-3" open={!onApply}>
        <summary className="cursor-pointer text-[14px] font-medium text-gn-fg">Pi 历史与审批</summary>
        <div>
          <label htmlFor="pi_sessions_dir" className="block text-[12px] text-gn-muted mb-1.5"><AgentIcon id="pi" /> Pi 历史目录 (pi_sessions_dir)</label>
          <input id="pi_sessions_dir" className={`${fieldClass} w-full`} placeholder="可选，填写 Host 上的绝对目录路径"
            value={config.pi_sessions_dir ?? ''} onChange={e => setConfig({ ...config, pi_sessions_dir: e.target.value })} />
          <p className="mt-1 text-[11px] text-gn-muted">启用后，有设备访问权限的用户可以看到该目录下的 Pi 原生会话。</p>
        </div>
        <div>
          <label htmlFor="pi_approval_extension" className="block text-[12px] text-gn-muted mb-1.5"><AgentIcon id="pi" /> Pi 工具审批扩展 (pi_approval_extension)</label>
          <div className="flex gap-2">
            <input id="pi_approval_extension" className={fieldClass} placeholder="可选，填写可信扩展文件的绝对路径"
              disabled={detecting === 'pi_approval_extension'} value={config.pi_approval_extension ?? ''}
              onChange={e => setConfig({ ...config, pi_approval_extension: e.target.value })} />
            {detectButton('pi_approval_extension', '填入随包扩展')}
          </div>
          <p className="mt-1 text-[11px] text-gn-muted">留空沿用 Pi 本机策略，工具可能直接执行。随包扩展会逐次请求模型工具调用确认。</p>
          {pi?.available && typeof pi.capabilities?.permissions === 'boolean' && <p className="mt-1 text-[12px] text-gn-muted">
            {pi.capabilities.permissions ? '当前 Host 已配置 Pi 工具审批扩展' : '当前 Host 沿用 Pi 本机策略'}
          </p>}
        </div>
        {feedback('pi_approval_extension')}
      </details>
    </fieldset>
  )
}
