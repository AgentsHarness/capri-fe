import { useChatStore } from '../../store/chat'
import { feature } from '../../store/chat/extensions'
import { MemoryModal } from './settings/MemoryModal'
import { AgentsModal } from './settings/AgentsModal'
import { McpPanel } from './tools/McpPanel'
import { ExtensionsModal } from './tools/ExtensionsModal'
import { PlanViewerModal } from '../approvals/PlanViewerModal'
import { WorkflowPanel } from './tools/WorkflowPanel'

export function RuntimePanels({ mcpOpen, closeMcp }: { mcpOpen: boolean; closeMcp: () => void }) {
  const agents = useChatStore(s => !!(feature(s, 'agents') || feature(s, 'personas')))
  const memory = useChatStore(s => !!feature(s, 'memory'))
  const plan = useChatStore(s => !!feature(s, 'plan'))
  const workflows = useChatStore(s => !!feature(s, 'workflows'))
  const catalogs = useChatStore(s => !!(feature(s, 'plugins') || feature(s, 'hooks') || feature(s, 'skills')))
  return <>
    {memory && <MemoryModal />}
    {agents && <AgentsModal />}
    {mcpOpen && <McpPanel open onClose={closeMcp} />}
    {(catalogs || workflows) && <ExtensionsModal />}
    {plan && <PlanViewerModal />}
    {workflows && <WorkflowPanel />}
  </>
}
