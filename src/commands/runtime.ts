import { canResumeWorktree, workspaceCan, workspaceCwd } from '../store/chat/workspace'
import { transport } from '../api/client'
import { useChatStore } from '../store/chat'
import { useUiStore } from '../store/ui'
import { usePromptQueue } from '../store/promptQueue'
import { activeRuntimeScope, selectedRuntimeModel, sessionCapability, sessionCommand, viewRuntime } from '../store/chat/runtimes'
import { selectRuntimeModel } from '../store/chat/runtimeModel'
import type { SlashArgItem, SlashCommand } from './registry'

const common = new Set(['search', 'new', 'resume', 'theme', 'multiline', 'timestamps', 'help'])
const session = new Set(['rename', 'copy', 'export', 'delete', 'compact'])

function levels(prefix = ''): SlashArgItem[] {
  const { modelId, catalog, effort } = selectedRuntimeModel(useChatStore.getState())
  const model = catalog?.availableModels.find((m) => m.modelId === (prefix || modelId))
  return (model?.reasoningEfforts ?? []).map((level) => {
    const value = prefix ? `${prefix} ${level}` : level
    return { display: level, matchText: value, insertText: value,
      description: model?.modelId === modelId && effort === level ? '当前' : '' }
  })
}

function modelSuggestions(args: string): SlashArgItem[] {
  const { catalog } = selectedRuntimeModel(useChatStore.getState())
  const models = catalog?.availableModels ?? []
  const target = models.find((m) => args.startsWith(`${m.modelId} `))
  if (target) return levels(target.modelId)
  return models.map(({ modelId, name, reasoningEfforts }) => ({
    display: name || modelId, matchText: `${modelId} ${name}`,
    insertText: modelId + (reasoningEfforts?.length ? ' ' : ''), description: modelId,
  }))
}

async function chooseModel(args: string, effortOnly = false) {
  const st = useChatStore.getState()
  const runtimeId = viewRuntime(st)
  if (!args) {
    useChatStore.setState({ runtimeMenuRequest: (st.runtimeMenuRequest ?? 0) + 1 })
    return
  }
  const initial = selectedRuntimeModel(st)
  const catalog = initial.catalog ?? await transport.runtimeModels(runtimeId, st.sessionId)
  if (activeRuntimeScope(useChatStore.getState()) !== activeRuntimeScope(st)) return
  const query = args.trim().toLowerCase()
  const models = catalog.availableModels
  const [id, ...tail] = query.split(/\s+/)
  const byName = models.filter((m) => m.name?.toLowerCase() === query)
  const model = effortOnly
    ? models.find((m) => m.modelId === (initial.modelId ?? catalog.currentModelId))
    : models.find((m) => m.modelId.toLowerCase() === id) ?? (byName.length === 1 ? byName[0] : undefined)
  if (!model) throw new Error('请从 /model 菜单中选择完整模型 ID')
  const effort = effortOnly ? query : model.modelId.toLowerCase() === id ? tail.join(' ') || undefined : undefined
  if (effort && !model.reasoningEfforts?.includes(effort)) {
    throw new Error(`此模型不支持 ${effort}。可选：${model.reasoningEfforts?.join(' / ') || '无'}`)
  }
  await selectRuntimeModel(useChatStore.getState, useChatStore.setState, runtimeId, st.sessionId, model.modelId, effort)
}

export function openBranches(tab: 'list' | 'tree' = 'list') {
  const st = useChatStore.getState()
  if (!st.sessionId || st.guestIdentity || !sessionCapability(st, tab === 'tree' ? 'branchTree' : 'fork')) return
  useUiStore.getState().openOverlay({ kind: 'branches', tab, sessionId: st.sessionId })
}

export function localSlashCommands(slashCommands: SlashCommand[]): SlashCommand[] {
  const state = useChatStore.getState()
  const actions = state.sessionId && !state.guestIdentity && sessionCapability(state, 'compact')
    ? slashCommands : slashCommands.filter((cmd) => cmd.name !== 'compact')
  return actions.filter((cmd) => cmd.name !== 'search' || (workspaceCan(state, 'contentSearch') && !!workspaceCwd(state)))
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
  if (available('modelSwitch') && (st.sessionId || available('modelPreview'))) {
    out.splice(2, 0, { name: 'model', description: '切换模型', argHint: '[provider/model [effort]]',
      suggestArgs: modelSuggestions, run: (args) => chooseModel(args) })
    if (available('reasoningEffort')) out.splice(3, 0, {
      name: 'effort', description: '设置当前模型的推理强度', argHint: '[level]', argsRequired: true,
      suggestArgs: () => levels(), run: (args) => chooseModel(args, true),
    })
  }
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
