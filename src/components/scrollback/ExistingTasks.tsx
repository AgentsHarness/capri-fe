import { usePane } from '../../hooks/usePane'
import { native, type NativeAction } from '../../api/rpc/native'
import { useNativeRead } from '../../hooks/useNativeRead'
import { usePendingAction } from '../../hooks/usePendingAction'
import { nativeFor, nativeScope } from '../../store/chat/native'
import { ConfirmButton } from '../ui/ConfirmButton'

const activeOnly = { activeOnly: true }

export function ExistingShares() {
  const { data, refresh } = useNativeRead<{ shareId: string; sessionIds: string[] }[]>(native.shares, activeOnly)
  return data?.map(row => <ExistingTask key={row.shareId} title={'LiveShare · ' + row.shareId + ' · ' + row.sessionIds.length + ' 个会话'}
    label="停止分享" params={{ shareId: row.shareId }} action={native.stopShare} refresh={refresh} />)
}

export function ExistingTask({ title, action, label = '停止', params, refresh }: {
  title: string; label?: string; action: NativeAction; params: Record<string, unknown>; refresh: () => void
}) {
  const { paneScope, pushToast, useChatStore } = usePane()
  const { runNative } = nativeFor(paneScope)
  const { busy, run } = usePendingAction()
  const scope = useChatStore(s => nativeScope(s, action))
  return <div className="flex shrink-0 items-center gap-3 px-2 text-xs text-gn-fg">
    <span title={title} className="min-w-0 flex-1 truncate">{title}</span>
    {scope && <ConfirmButton className="py-2 text-gn-red" disabled={busy} action={label} message={title + '，确认' + label + '？'}
      onConfirm={() => void run('stop', async () => {
        try { await runNative(scope, action, params) }
        catch (error) { pushToast(String(error), { type: 'error' }) }
        refresh()
      })}>{label}</ConfirmButton>}
  </div>
}
