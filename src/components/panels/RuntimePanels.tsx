import { useChatStore } from '../../store/chat'
import { extensionScope, feature } from '../../store/chat/extensions'
import { useUiStore } from '../../store/ui'
import { MemoryModal } from './settings/MemoryModal'
import { AgentsModal } from './settings/AgentsModal'
import { McpPanel } from './tools/McpPanel'
import { ExtensionsModal } from './tools/ExtensionsModal'
import { PlanViewerModal } from '../approvals/PlanViewerModal'
import { WorkflowPanel } from './tools/WorkflowPanel'
import { TeamPanel } from './tools/TeamPanel'
import { NativePanel } from './tools/NativePanel'

export function RuntimePanels({ mcpOpen, closeMcp }: { mcpOpen: boolean; closeMcp: () => void }) {
  const agents = useChatStore(s => !!(feature(s, 'agents') || feature(s, 'personas')))
  const memory = useChatStore(s => !!feature(s, 'memory'))
  const plan = useChatStore(s => !!feature(s, 'plan'))
  const workflows = useChatStore(s => !!feature(s, 'workflows'))
  const teamOpen = useUiStore(s => s.overlay?.kind === 'dsh-team')
  const native = useUiStore(s => s.overlay?.kind === 'native' ? s.overlay : undefined)
  const team = useChatStore(s => teamOpen && feature(s, 'team') ? extensionScope(s) : undefined)
  const catalogs = useChatStore(s => !!(feature(s, 'plugins') || feature(s, 'hooks') || feature(s, 'skills')))
  return <>
    {native && <NativePanel key={native.scope} scope={native.scope} section={native.section} prefill={native.prefill} />}
    {memory && <MemoryModal />}
    {agents && <AgentsModal />}
    {mcpOpen && <McpPanel open onClose={closeMcp} />}
    {(catalogs || workflows) && <ExtensionsModal />}
    {plan && <PlanViewerModal />}
    {workflows && <WorkflowPanel />}
    {team && <TeamPanel key={team} scope={team} />}
  </>
}
