import { usePane } from '../../hooks/usePane'
import { deferredPanel } from '../panels/DeferredPanel'

const BlockViewerDeferred = deferredPanel(() => import('./BlockViewer'))

/** 仅在查看器打开时下载 BlockViewer 及其子代理时间线分包。 */
export function BlockViewerHost() {
  const { useChatStore } = usePane()
  const open = useChatStore(s => s.viewerEntryId != null || s.viewerTask != null)
  if (!open) return null
  return (
    <BlockViewerDeferred onClose={() => useChatStore.getState().closeViewer()}>
      {({ BlockViewer }) => <BlockViewer />}
    </BlockViewerDeferred>
  )
}
