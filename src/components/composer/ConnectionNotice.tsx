import { usePane } from '../../hooks/usePane'

export function ConnectionNotice() {
  const { useChatStore } = usePane()
  const last = useChatStore(state => state.recovery)
  const hub = useChatStore(state => state.layerErrors?.hub?.id)
  const offline = useChatStore(state => state.hosts?.some(host => host.hostId === state.hostId && !host.online))
  if (!last) return null
  const time = last.at && new Date(last.at).toLocaleTimeString('zh-CN', { hour12: false })
  return (
    <div className="flex items-center gap-2 px-2 py-1 text-[11px]" role="status">
      <span className="shrink-0 text-gn-orange">
        {hub === 'hub-ws' ? '设备与 Hub 断开' : offline ? 'Host 离线' : '状态待确认'} · {last.reattach ? '恢复原会话中' : '自动重连中'}
      </span>
      {time && <span className="min-w-0 truncate text-gn-muted" title={last.progress}>上次确认 {time} · {last.progress}</span>}
    </div>
  )
}
