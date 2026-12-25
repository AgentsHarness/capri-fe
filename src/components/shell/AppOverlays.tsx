import { usePane } from '../../hooks/usePane'
import { deferredPanel } from '../panels/DeferredPanel'

const ArchivePanel = deferredPanel(() => import('../session/ArchivePanel'))
const SessionActionDialog = deferredPanel(() => import('../session/SessionActionDialog'))
const SessionInfoModal = deferredPanel(() => import('../session/SessionInfoModal'))
const SessionBranches = deferredPanel(() => import('../session/SessionBranches'))
const ContextModal = deferredPanel(() => import('../session/ContextModal'))
const SessionUsageModal = deferredPanel(() => import('../session/SessionUsageModal'))
const RewindPicker = deferredPanel(() => import('../session/RewindPicker'))
const ContentSearchModal = deferredPanel(() => import('../session/ContentSearchModal'))

/** 单次订阅 overlay.kind，仅在对应弹窗打开时下载并挂载其分包。 */
export function AppOverlays() {
  const { useUiStore } = usePane()
  const kind = useUiStore(s => s.overlay?.kind)
  const close = () => useUiStore.getState().closeOverlay(kind)

  if (kind === 'archive') {
    return <ArchivePanel onClose={close}>{({ ArchivePanel }) => <ArchivePanel />}</ArchivePanel>
  }
  if (kind === 'session-action') {
    return <SessionActionDialog onClose={close}>{({ SessionActionDialog }) => <SessionActionDialog />}</SessionActionDialog>
  }
  if (kind === 'session-info') {
    return <SessionInfoModal onClose={close}>{({ SessionInfoModal }) => <SessionInfoModal />}</SessionInfoModal>
  }
  if (kind === 'branches') {
    return <SessionBranches onClose={close}>{({ SessionBranches }) => <SessionBranches />}</SessionBranches>
  }
  if (kind === 'context') {
    return <ContextModal onClose={close}>{({ ContextModal }) => <ContextModal />}</ContextModal>
  }
  if (kind === 'session-usage') {
    return <SessionUsageModal onClose={close}>{({ SessionUsageModal }) => <SessionUsageModal />}</SessionUsageModal>
  }
  if (kind === 'rewind') {
    return <RewindPicker onClose={close}>{({ RewindPicker }) => <RewindPicker />}</RewindPicker>
  }
  if (kind === 'content-search') {
    return <ContentSearchModal onClose={close}>{({ ContentSearchModal }) => <ContentSearchModal />}</ContentSearchModal>
  }
  return null
}
