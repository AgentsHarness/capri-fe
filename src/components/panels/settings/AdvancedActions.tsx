import { useState } from 'react'
import { useChatStore } from '../../../store/chat'
import { extension, sessionExtension } from '../../../store/chat/extensions'
import { commandAccess } from '../../../store/chat/commandAccess'
import { useUiStore } from '../../../store/ui'
import { openAgentsModal } from './AgentsModal'

const button = 'rounded border border-gn-prompt-border px-3 py-1.5 text-xs text-gn-fg hover:bg-gn-bg-highlight disabled:opacity-40'
const input = 'min-w-0 rounded border border-gn-prompt-border bg-gn-bg-dark px-2 py-1.5 text-xs text-gn-fg'

export function AdvancedActions() {
  const agents = useChatStore(s => extension(s, 'grok.agents'))
  const personas = useChatStore(s => extension(s, 'grok.personas'))
  const memory = useChatStore(s => sessionExtension(s, 'grok.memory'))
  const goal = useChatStore(s => sessionExtension(s, 'host.goal'))
  const manage = useChatStore(s => sessionExtension(s, 'host.goal', true))
  const idle = useChatStore(s => commandAccess(s).idle)
  const active = useChatStore(s => s.goalState)
  const close = useUiStore(s => s.closeOverlay)
  const [objective, setObjective] = useState('')
  const [budget, setBudget] = useState('')
  if (!agents && !personas && !memory && !goal) return null
  return <section className="space-y-3 px-4 py-3">
    <h3 className="text-sm font-semibold text-gn-fg">Grok 高级功能</h3>
    <div className="flex flex-wrap gap-2">
      {agents && <button className={button} onClick={() => { close(); openAgentsModal('agents') }}>Agents · 代理</button>}
      {personas && <button className={button} onClick={() => { close(); openAgentsModal('personas') }}>Personas · 人格</button>}
      {memory && <button className={button} onClick={() => useChatStore.getState().openMemory()}>记忆</button>}
      {goal && <button className={button} onClick={() => {
        close()
        if (active && manage) useUiStore.getState().openOverlay({ kind: 'goal-panel' })
        void useChatStore.getState().goalStatus()
      }}>查看目标状态</button>}
    </div>
    {manage && <form className="flex flex-wrap gap-2" onSubmit={e => {
      e.preventDefault()
      if (!idle || !objective.trim()) return
      close()
      void useChatStore.getState().goalSet(objective.trim(), budget ? Number(budget) : undefined)
    }}>
      <input aria-label="目标描述" className={`${input} flex-1`} required placeholder="目标描述" value={objective} onChange={e => setObjective(e.target.value)} />
      <input aria-label="Token 预算" className={`${input} w-36`} type="number" min={1} step={1} placeholder="Token 预算（可选）" value={budget} onChange={e => setBudget(e.target.value)} />
      <button className={button} disabled={!idle || !objective.trim()}>{active ? '替换目标' : '启动目标'}</button>
    </form>}
  </section>
}
