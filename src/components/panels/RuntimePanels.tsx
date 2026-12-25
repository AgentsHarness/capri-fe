import { useEffect, useState } from 'react'
import { catalogsFor, type AgentsTab } from '../../commands/catalogs'
import { usePane } from '../../hooks/usePane'
import { extensionScope, feature } from '../../store/chat/extensions'
import { deferredPanel } from './DeferredPanel'

const Memory = deferredPanel(() => import('./settings/MemoryModal'))
const Agents = deferredPanel(() => import('./settings/AgentsModal'))
const Mcp = deferredPanel(() => import('./tools/McpPanel'))
const Extensions = deferredPanel(() => import('./tools/ExtensionsModal'))
const Plan = deferredPanel(() => import('../approvals/PlanViewerModal'))
const Workflow = deferredPanel(() => import('./tools/WorkflowPanel'))
const Team = deferredPanel(() => import('./tools/TeamPanel'))

/** 提前注册 /agents 与 /personas 命令入口，首次打开时再加载弹窗分包。 */
function AgentsHost() {
  const { paneScope } = usePane()
  const { registerAgentsOpener } = catalogsFor(paneScope)
  const [state, setState] = useState<{ open: boolean; tab: AgentsTab }>({ open: false, tab: 'agents' })

  useEffect(() => {
    registerAgentsOpener((tab) => setState({ open: true, tab }))
    return () => registerAgentsOpener(() => {})
  }, [registerAgentsOpener])

  if (!state.open) return null
  const close = () => setState(s => ({ ...s, open: false }))
  return (
    <Agents onClose={close}>
      {({ AgentsModal }) => (
        <AgentsModal
          initialOpen
          initialTab={state.tab}
          onClose={close}
        />
      )}
    </Agents>
  )
}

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
    {agents && <AgentsHost />}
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
