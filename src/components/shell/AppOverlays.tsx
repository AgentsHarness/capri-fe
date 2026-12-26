import { usePane } from '../../hooks/usePane'
import { ArchivePanel } from '../session/ArchivePanel'
import { ContentSearchModal } from '../session/ContentSearchModal'
import { ContextModal } from '../session/ContextModal'
import { RewindPicker } from '../session/RewindPicker'
import { SessionActionDialog } from '../session/SessionActionDialog'
import { SessionBranches } from '../session/SessionBranches'
import { SessionInfoModal } from '../session/SessionInfoModal'
import { SessionUsageModal } from '../session/SessionUsageModal'

/** 会话操作同步打开，只挂载当前弹窗。 */
export function AppOverlays() {
  const { useUiStore } = usePane()
  const kind = useUiStore(s => s.overlay?.kind)
  switch (kind) {
    case 'archive': return <ArchivePanel />
    case 'content-search': return <ContentSearchModal />
    case 'context': return <ContextModal />
    case 'rewind': return <RewindPicker />
    case 'session-action': return <SessionActionDialog />
    case 'branches': return <SessionBranches />
    case 'session-info': return <SessionInfoModal />
    case 'session-usage': return <SessionUsageModal />
    default: return null
  }
}
