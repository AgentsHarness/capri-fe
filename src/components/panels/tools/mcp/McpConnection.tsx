import { useEffect, useMemo, useState } from 'react'
import { native, type NativeAction } from '../../../../api/rpc/native'
import { useNativeRead } from '../../../../hooks/useNativeRead'
import { usePendingAction } from '../../../../hooks/usePendingAction'
import { safeHttpUrl } from '../../../../lib/mcpElicit'
import type { McpRow } from '../../../../lib/mcpPanel'
import { useChatStore } from '../../../../store/chat'
import { nativeAllowed, nativeScope, runNative } from '../../../../store/chat/native'
import { ConfirmButton } from '../../../ui/ConfirmButton'

type Progress = { id?: string; phase: string; callbackRequired?: boolean; error?: string; lastError?: string; url?: string; authorizationUrl?: string }
const phases: Record<string, string> = {
  starting: '正在发起授权', waiting: '等待浏览器授权', 'waiting-browser': '等待浏览器授权',
  exchanging: '正在验证授权', committing: '正在保存授权',
}
const button = 'rounded px-2 py-1.5 text-gn-cyan hover:bg-gn-bg-highlight disabled:opacity-50'

export function McpConnection({ row, failed, connected, locked, started, onRefresh, onFinish }: {
  row: McpRow; failed: boolean; connected: boolean; locked: boolean; started: boolean
  onRefresh: () => void; onFinish: () => void
}) {
  const { name } = row
  const params = useMemo(() => ({ name }), [name])
  const pi = useChatStore(s => nativeAllowed(s, native.piAuth))
  const dsh = useChatStore(s => nativeAllowed(s, native.dshAuth))
  const probe = useChatStore(s => nativeAllowed(s, native.probeMcp))
  const reload = useChatStore(s => nativeAllowed(s, native.reloadMcp))
  const reconnect = useChatStore(s => nativeAllowed(s, native.reconnectMcp))
  const [error, setError] = useState('')
  const [url, setUrl] = useState('')
  const { busy, run } = usePendingAction()
  const watch = started || !!phases[row.authStatus ?? ''] || row.authRequired === true
  const status = useNativeRead<Progress>(pi ? native.piAuth : native.dshAuth, params, watch && !locked && !busy)
  const { data, refresh, loading } = status
  const phase = data?.phase ?? ''
  const waiting = phases[phase]
  const link = data?.authorizationUrl || data?.url
  useEffect(() => {
    if (!waiting || loading) return
    const timer = window.setTimeout(refresh, 2000)
    return () => window.clearTimeout(timer)
  }, [waiting, loading, refresh])
  useEffect(() => {
    if (started && (phase === 'completed' || phase === 'authorized' || phase === 'cancelled')) onFinish()
  }, [started, phase, onFinish])
  const logout = connected && (dsh || (pi && !!row.url))
  if (!((failed && (probe || reload || reconnect)) || logout || (watch && (pi || dsh)) || error)) return null
  const disabled = locked || busy
  function submit(action: NativeAction, extra: Record<string, unknown> = {}) {
    const scope = nativeScope(useChatStore.getState(), action)
    if (!scope || disabled) return
    void run(action.action, async () => {
      setError('')
      try {
        await runNative(scope, action, action === native.reloadMcp ? {} : { name, ...extra })
        if (action === native.piCallback) {
          setUrl('')
          refresh()
        } else if (action === native.piCancel || action === native.dshCancel || action === native.piLogout || action === native.dshLogout) {
          onFinish()
        } else onRefresh()
      } catch (e) { setError(e instanceof Error ? e.message : String(e)) }
    })
  }
  const failure = error || status.error || data?.error || data?.lastError
  return <div className="mx-3 mb-2 flex flex-wrap items-center gap-1 text-xs text-gn-fg2">
    {failed && !waiting && probe && <>
      <button disabled={disabled} className={button} onClick={() => submit(native.probeMcp)}>检查连接</button>
      <button disabled={disabled} className={button} onClick={() => submit(native.restartMcp)}>重启服务</button>
    </>}
    {failed && !waiting && reconnect && <ConfirmButton className={button} disabled={disabled} action="重新连接"
      message={'重新连接「' + name + '」会重载 Pi 扩展，继续吗？'} onConfirm={() => submit(native.reconnectMcp)}>重新连接</ConfirmButton>}
    {failed && reload && <ConfirmButton className={button} disabled={disabled} action="重载全部服务"
      message="将重载 Codex 的全部 MCP 服务，继续吗？" onConfirm={() => submit(native.reloadMcp)}>重载全部服务</ConfirmButton>}
    {logout && !waiting && <ConfirmButton className={button} disabled={disabled} action="退出授权"
      message={'退出「' + name + '」的授权？'} onConfirm={() => submit(pi ? native.piLogout : native.dshLogout)}>退出授权</ConfirmButton>}
    {waiting && <>
      <span role="status">{waiting}</span>
      {!started && link && safeHttpUrl(link) && <a href={link} target="_blank" rel="noreferrer" className={button}>继续授权</a>}
      <button className={button} disabled={disabled || (dsh && !data?.id)}
        onClick={() => submit(pi ? native.piCancel : native.dshCancel, { id: data?.id })}>取消授权</button>
      {pi && phase === 'waiting' && data?.callbackRequired && <div className="flex w-full gap-1">
        <input type="url" className="min-w-0 flex-1 rounded border border-gn-prompt-border bg-gn-bg-dark px-2 text-base sm:text-xs"
          aria-label="浏览器回调地址" placeholder="粘贴完整回调地址" value={url} onChange={e => setUrl(e.target.value)} />
        <button className={button} disabled={disabled || !safeHttpUrl(url.trim())} onClick={() => submit(native.piCallback, { url: url.trim() })}>提交回调</button>
      </div>}
    </>}
    {failure && <div role="alert" className="w-full break-all text-gn-red">{failure}
      {status.error && <button className={button} onClick={refresh}>重试</button>}
    </div>}
  </div>
}
