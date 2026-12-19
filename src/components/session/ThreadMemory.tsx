import { usePane } from '../../hooks/usePane'
import { useState } from 'react'
import { native } from '../../api/rpc/native'
import { useNativeRead } from '../../hooks/useNativeRead'
import { usePendingAction } from '../../hooks/usePendingAction'
import { nativeFor, nativeAllowed, nativeBusy } from '../../store/chat/native'

export function ThreadMemory({ initialOpen }: { initialOpen: boolean }) {
  const { paneScope, pushToast, useChatStore } = usePane()
  const { runNative } = nativeFor(paneScope)
  const [open, setOpen] = useState(initialOpen)
  const { busy, run } = usePendingAction()
  const memory = useNativeRead<{ summary?: string }>(native.threadMemory, undefined, open)
  const info = useNativeRead<{ memoryMode?: string }>(native.threadOverview, undefined, open)
  const canWrite = useChatStore(s => nativeAllowed(s, native.setThreadMemory))
  const blocked = useChatStore(s => nativeBusy(s, native.setThreadMemory))
  // Some app-server versions return the summary but omit the current mode.
  // Offer explicit choices until a read or successful write confirms it.
  const [confirmed, setConfirmed] = useState<string>()
  const mode = info.data?.memoryMode ?? confirmed
  const enabled = mode === 'enabled'
  const error = memory.error || info.error
  function refresh() {
    info.refresh()
    memory.refresh()
  }
  function change(value: 'enabled' | 'disabled') {
    const scope = memory.scope
    if (!scope) return
    void run('mode', async () => {
      try {
        await runNative(scope, native.setThreadMemory, { mode: value })
        setConfirmed(value)
        refresh()
      } catch (error) { pushToast(String(error), { type: 'error' }) }
    })
  }
  const disabled = busy || blocked || info.loading
  return <div className="border-b border-gn-prompt-border/50 px-4 text-xs text-gn-fg">
    <div className="flex items-center gap-3">
      <button className="flex-1 py-2.5 text-left" aria-expanded={open} onClick={() => setOpen(!open)}>
        {open ? '▾' : '▸'} 本会话记忆
      </button>
      {open && canWrite && (enabled || mode === 'disabled' ? (
        <button className="py-2 text-gn-cyan disabled:opacity-50" role="switch" aria-checked={enabled}
          aria-label="使用本会话记忆" title={blocked ? '回合结束后可修改' : undefined} disabled={disabled}
          onClick={() => change(enabled ? 'disabled' : 'enabled')}>{enabled ? '已开启 · 关闭' : '已关闭 · 开启'}</button>
      ) : !info.loading && <>
        <button className="py-2 text-gn-cyan disabled:opacity-50" disabled={disabled} onClick={() => change('enabled')}>开启</button>
        <button className="py-2 text-gn-cyan disabled:opacity-50" disabled={disabled} onClick={() => change('disabled')}>关闭</button>
      </>)}
    </div>
    {open && <div className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words pb-3 leading-relaxed text-gn-fg2">
      {memory.loading ? '读取中…' : memory.data?.summary || (mode === 'disabled' ? '已关闭会话记忆' : '暂无记忆摘要')}
      {error && <div role="alert" className="text-gn-red">{error} <button onClick={refresh}>重试</button></div>}
    </div>}
  </div>
}
