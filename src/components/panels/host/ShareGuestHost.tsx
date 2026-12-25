import { usePane } from '../../../hooks/usePane'
import { deferredPanel } from '../DeferredPanel'

const ShareGuestModalDeferred = deferredPanel(() => import('./ShareGuestModal'))

/** 分享弹窗宿主：仅在右键/菜单发起分享时加载 ShareGuestModal 分包。 */
export function ShareGuestHost() {
  const { useUiStore } = usePane()
  const target = useUiStore(state => state.shareTarget)
  if (!target) return null
  const close = () => useUiStore.getState().setShareTarget()
  return (
    <ShareGuestModalDeferred onClose={close}>
      {({ ShareGuestModal }) => <ShareGuestModal target={target} onClose={close} />}
    </ShareGuestModalDeferred>
  )
}
