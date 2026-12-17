import { useEffect, useState, type Dispatch, type SetStateAction } from 'react'
import { Cpu, RefreshCw, Search } from 'lucide-react'
import { detectRuntime, runtimeStatus, type DetectTarget, type HostConfig, type RuntimeStatus } from '../../../api/hostSettings'
import { Spinner } from '../../ui/Spinner'
import { AgentIcon } from '../../ui/AgentIcon'

import { runtimeBinaries as runtimes } from '../../../api/runtimeBinaries'

const fieldClass = 'min-w-0 flex-1 rounded border border-gn-prompt-border bg-gn-bg-base px-3 py-1.5 text-[13px] font-mono text-gn-fg outline-none focus:border-gn-cyan'
const buttonClass = 'flex shrink-0 items-center gap-1 rounded border border-gn-prompt-border px-3 py-1.5 text-[12px] text-gn-fg hover:bg-gn-bg-highlight disabled:opacity-50'

interface Props {
  config: HostConfig
  setConfig: Dispatch<SetStateAction<HostConfig>>
  environment: string[]
  waitingForRestart?: string
  onRestart: () => void
  saving: boolean
}

export function RuntimeSettings({ config, setConfig, environment, waitingForRestart, onRestart, saving }: Props) {
  const [detecting, setDetecting] = useState<DetectTarget>()
  const [detectError, setDetectError] = useState('')
  const [status, setStatus] = useState<RuntimeStatus>()
  const [statusError, setStatusError] = useState('')
  const [refresh, setRefresh] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let timer: ReturnType<typeof setTimeout> | undefined
    async function read() {
      try {
        const next = await runtimeStatus(signal)
        if (signal.aborted) return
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
      }
      if (waitingForRestart) timer = setTimeout(read, 3000)
    }
    void read()
    return () => {
      controller.abort()
      clearTimeout(timer)
    }
  }, [waitingForRestart, refresh, onRestart])

  async function detect(target: DetectTarget) {
    setDetecting(target)
    setDetectError('')
    try {
      const path = await detectRuntime(target)
      const key = target === 'pi_approval_extension' ? target : `${target}_bin`
      setConfig(current => ({ ...current, [key]: path }))
    } catch (e) {
      setDetectError(e instanceof Error ? e.message : String(e))
    } finally {
      setDetecting(undefined)
    }
  }

  function detectButton(target: DetectTarget, text: string) {
    return (
      <button type="button" className={buttonClass} disabled={!!detecting} onClick={() => void detect(target)}>
        {detecting === target ? <Spinner size={13} /> : <Search size={13} />}
        {text}
      </button>
    )
  }

  const pi = status?.runtimes.find(row => row.id === 'pi')
  return (
    <fieldset id="runtimes" disabled={saving} className="min-w-0 rounded-lg border border-gn-prompt-border bg-gn-bg-dark/40 p-5 space-y-4">
      <div className="flex items-center gap-2 border-b border-gn-prompt-border pb-3">
        <Cpu size={16} className="text-gn-magenta" />
        <h2 className="flex-1 text-[14px] font-medium text-gn-fg">Agent 运行时</h2>
        <button type="button" className={buttonClass} onClick={() => setRefresh(value => value + 1)}>
          <RefreshCw size={13} />刷新能力
        </button>
      </div>
      <div className="space-y-1.5 text-[12px] text-gn-muted">
        <label className="flex items-center gap-3">
          默认运行时
          {config.default_runtime && <AgentIcon id={config.default_runtime} />}
          <select value={config.default_runtime ?? ''} className={fieldClass}
            onChange={e => setConfig({ ...config, default_runtime: e.target.value })}>
            <option value="">自动选择</option>
            {runtimes.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
        <p>浏览器已记住的选择优先。自动选择时，Host 按 ID 排序取首个可用运行时。</p>
        {status && <p role="status">当前 Host 默认运行时为 {status.defaultRuntimeId && <AgentIcon id={status.defaultRuntimeId} />} {status.runtimes.find(row => row.id === status.defaultRuntimeId)?.name || '无可用项'}。</p>}
        {environment.length > 0 && <p className="break-words text-gn-yellow">环境变量优先于文件配置：{environment.join('、')}</p>}
        {statusError && <p role="alert" className="text-gn-yellow">{statusError}</p>}
      </div>
      {runtimes.map(({ id, name, automatic }) => {
        const key = `${id}_bin` as const
        const row = status?.runtimes.find(runtime => runtime.id === id)
        return (
          <div key={id}>
            <div className="flex flex-wrap items-center justify-between gap-1 mb-1.5 text-[12px] text-gn-muted">
              <label htmlFor={key}><AgentIcon id={id} /> {name} 可执行文件 ({key})</label>
              {status && <span className={row?.available ? 'text-gn-green' : 'text-gn-yellow'}>
                {row?.available ? '当前可用' : '当前不可用'}{status.defaultRuntimeId === id && ' · 默认'}
              </span>}
            </div>
            <div className="flex gap-2">
              <input id={key} value={config[key] ?? ''} disabled={detecting === id}
                onChange={e => setConfig({ ...config, [key]: e.target.value })}
                placeholder={automatic ? `留空自动寻找 ${id}` : `填入 ${id} 或绝对路径启用，留空关闭`} className={fieldClass} />
              {detectButton(id, `探测 ${id}`)}
            </div>
          </div>
        )
      })}
      <p className="text-[11px] text-gn-muted">Codex 和 DSH 为实验功能，填入路径并保存重启后启用，清空后关闭。探测只检查文件路径。</p>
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
      {detectError && <p role="alert" className="text-[12px] text-gn-red">{detectError}</p>}
    </fieldset>
  )
}
