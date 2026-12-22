import { usePane } from '../../hooks/usePane'
import { extensionScope, feature } from '../../store/chat/extensions'
import { deferredPanel } from './DeferredPanel'
import { AgentsModal } from './settings/AgentsModal'

const Memory = deferredPanel(() => import('./settings/MemoryModal'))
const Mcp = deferredPanel(() => import('./tools/McpPanel'))
const Extensions = deferredPanel(() => import('./tools/ExtensionsModal'))
const Plan = deferredPanel(() => import('../approvals/PlanViewerModal'))
const Workflow = deferredPanel(() => import('./tools/WorkflowPanel'))
const Team = deferredPanel(() => import('./tools/TeamPanel'))

export function RuntimePanels({ mcpOpen, closeMcp }: { mcpOpen: boolean; closeMcp: () => void }) {
  const { useChatStore, useUiStore } = usePane()
  const agents = useChatStore(s => !!(feature(s, 'agents') || feature(s, 'personas')))
  const memory = useChatStore(s => !!feature(s, 'memory'))
  const plan = useChatStore(s => !!feature(s, 'plan'))
  const workflows = useChatStore(s => !!feature(s, 'workflows'))
  const overlay = useUiStore(s => s.overlay?.kind)
  const close = () => useUiStore.getState().closeOverlay(overlay)
  const team = useChatStore(s => overlay === 'dsh-team' && feature(s, 'team') ? extensionScope(s) : undefined)
  const catalogs = useChatStore(s => overlay === 'extensions' &&
    (workflows || !!(feature(s, 'plugins') || feature(s, 'hooks') || feature(s, 'skills'))))
  return <>
    {memory && <Memory active={overlay === 'memory'} onClose={close}>
      {({ MemoryModal }) => <MemoryModal />}
    </Memory>}
    {/* /agents 和 /personas 依赖挂载时注册的命令入口。 */}
    {agents && <AgentsModal />}
    {mcpOpen && <Mcp onClose={closeMcp}>
      {({ McpPanel }) => <McpPanel open onClose={closeMcp} />}
    </Mcp>}
    {catalogs && <Extensions onClose={close}>
      {({ ExtensionsModal }) => <ExtensionsModal />}
    </Extensions>}
    {plan && <Plan active={overlay === 'plan-viewer'} onClose={close}>
      {({ PlanViewerModal }) => <PlanViewerModal />}
    </Plan>}
    {workflows && <Workflow active={overlay === 'workflow-panel'} onClose={close}>
      {({ WorkflowPanel }) => <WorkflowPanel />}
    </Workflow>}
    {team && <Team key={team} onClose={close}>
      {({ TeamPanel }) => <TeamPanel scope={team} />}
    </Team>}
  </>
}
