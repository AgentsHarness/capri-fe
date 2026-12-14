import { canResumeWorktree, workspaceCan, workspaceCwd } from '../store/chat/workspace'
import { transport } from '../api/client'
import { useChatStore } from '../store/chat'
import { useUiStore } from '../store/ui'
import { usePromptQueue } from '../store/promptQueue'
import { activeRuntimeScope, sessionCapability, sessionCommand } from '../store/chat/runtimes'
import { activeModel, modelAccess } from '../store/chat/modelCatalog'
import type { SlashCommand } from './registry'

const common = new Set(['model', 'effort', 'search', 'new', 'resume', 'theme', 'multiline', 'timestamps', 'help'])
const session = new Set(['rename', 'copy', 'export', 'delete', 'compact'])

export function openBranches(tab: 'list' | 'tree' = 'list') {
  const st = useChatStore.getState()
  if (!st.sessionId || st.guestIdentity || !sessionCapability(st, tab === 'tree' ? 'branchTree' : 'fork')) return
  useUiStore.getState().openOverlay({ kind: 'branches', tab, sessionId: st.sessionId })
}

export function localSlashCommands(slashCommands: SlashCommand[]): SlashCommand[] {
  const state = useChatStore.getState()
  const actions = state.sessionId && !state.guestIdentity && sessionCapability(state, 'compact')
    ? slashCommands : slashCommands.filter((cmd) => cmd.name !== 'compact')
  const access = modelAccess(state)
  return actions.filter(({ name }) => {
    if (name === 'model') return access.read
    if (name === 'effort') {
      const model = activeModel(state)
      return access.effort && (!model || !!model.reasoningEfforts?.length)
    }
    return true
  }).filter((cmd) => cmd.name !== 'search' || (workspaceCan(state, 'contentSearch') && !!workspaceCwd(state)))
    .map((cmd) => cmd.name === 'fork' && !canResumeWorktree(state)
      ? { ...cmd, description: '派生当前会话', argHint: undefined, suggestArgs: undefined } : cmd)
}

// Filter before ranking, matching and accepting. A stale Grok skill or alias
// must not win over a command supplied by the active workspace.
export function runtimeSlashCommands(local: SlashCommand[]): SlashCommand[] {
  const st = useChatStore.getState()
  const available = (key: Parameters<typeof sessionCapability>[1]) => sessionCapability(st, key)
  const out = local.filter(({ name }) => {
    if (common.has(name) || name === 'settings') return true
    if (!st.sessionId) return false
    switch (name) {
      case 'context':
      case 'usage':
      case 'session-info': return !!sessionCommand(st, `/${name}`)
      default: return session.has(name)
    }
  })
  if (st.sessionId && available('fork')) out.push({ name: 'fork', description: '从历史提问创建分支', run: () => openBranches() })
  if (st.sessionId && available('clone')) out.push({ name: 'clone', description: '复制当前分支的全部上下文', run: () => st.forkSession() })
  if (st.sessionId && available('branchTree')) out.push({ name: 'tree', description: '查看会话分支树', run: () => openBranches('tree') })
  if (st.sessionId && available('queueClear')) out.push({ name: 'clear-queue', description: '清空等待中的消息', run: async () => {
    if (!st.sessionId || st.guestIdentity) return
    const queue = usePromptQueue.getState()
    if (queue.sessionId === st.sessionId && queue.queue.length) queue.clear()
    else await transport.queueClear(st.sessionId)
  } })
  if (!available('commands') || st.runtimeCommands?.key !== activeRuntimeScope(st)) return out
  const claimed = new Set(out.flatMap(({ name, aliases }) => [name, ...(aliases ?? [])]))
  claimed.add('model')
  claimed.add('effort')
  claimed.add('search')
  claimed.add('compact') // A disabled local action must not become a remote prompt.
  for (const item of st.runtimeCommands.items) {
    const name = item.name.trim()
    const key = name.toLowerCase()
    if (!key || claimed.has(key)) continue
    claimed.add(key)
    out.push({ name, source: item.source === 'skill' ? 'skill' : 'agent',
      description: item.description || (item.source === 'prompt' ? '提示模板' : '扩展命令'),
      run: (args) => st.send(`/${name}${args ? ` ${args}` : ''}`),
    })
  }
  return out
}
