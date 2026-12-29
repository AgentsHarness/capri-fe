import { paneService } from '../store/paneScope'
import { extension, extensionScope, feature } from '../store/chat/extensions'
import type { ContentBlock } from '../api/types'
import { chatFor } from '../store/chat/store'
import { branchAccess, canCycleMode, commandAccess } from '../store/chat/commandAccess'
import { catalog } from '../store/chat/commandCatalog'
import { activeModel, modelAccess, modelBusy } from '../store/chat/modelCatalog'
import { queueAccess } from '../store/chat/queueAccess'
import { runtimeFeatures } from '../store/chat/runtimeFeatures'
import { canDeleteSessionDirectly, currentRuntime, sessionCapability, sessionCommand } from '../store/chat/runtimes'
import { workspaceCan, workspaceCwd, workspaceScope } from '../store/chat/workspace'
import { queueFor } from '../store/promptQueue'
import { toastFor } from '../store/toast'
import { uiFor } from '../store/ui'
import type { SlashCommand } from './registry'

function tokens(command: Pick<SlashCommand, 'name' | 'aliases'>) {
  return [command.name, ...(command.aliases ?? [])].map((name) => name.toLowerCase())
}

// Keep all local names and aliases out of the plain prompt fallback.
export function reservedTokens(registered: SlashCommand[]) {
  return new Set(['clone', 'tree', 'clear-queue', 'marketplace', ...registered.flatMap(tokens)])
}

export const commandRuntimeFor = paneService((pane) => {
  const { useChatStore } = chatFor(pane)
  const { usePromptQueue, reconcileQueue } = queueFor(pane)
  const { pushToast } = toastFor(pane)
  const { useUiStore } = uiFor(pane)

  function openBranches(tab: 'list' | 'tree' = 'list') {
    const st = useChatStore.getState()
    if (!st.sessionId || !branchAccess(st)[tab === 'tree' ? 'tree' : 'fork']) return
    useUiStore.getState().openOverlay({ kind: 'branches', scope: workspaceScope(st), tab, sessionId: st.sessionId })
  }

  function available(rule: NonNullable<SlashCommand['extension']>, state = useChatStore.getState()) {
    if (!extension(state, rule.key, rule.manage)) return false
    if (rule.workspace && !workspaceCan(state, rule.workspace)) return false
    if (rule.when === 'mode') return canCycleMode(state)
    if (rule.when === 'catalog') {
      return currentRuntime(state)?.capabilities.catalogRuntimeScoped === true
        ? commandAccess(state).ready
        : commandAccess(state).session
    }
    return commandAccess(state)[rule.when]
  }

  // A picker can hold a command across an async read or a device switch.
  function forInvocation(cmd: SlashCommand): SlashCommand {
    const rule = cmd.extension
    if (!rule) return cmd
    const scope = extensionScope(useChatStore.getState())
    return {
      ...cmd,
      run(args, images) {
        const state = useChatStore.getState()
        if (scope === extensionScope(state) && available(rule, state)) return cmd.run(args, images)
      },
    }
  }

  function localCommands(registered: SlashCommand[]) {
    const s = useChatStore.getState()
    const access = commandAccess(s)
    const history = branchAccess(s)
    const models = modelAccess(s)
    const canSelectModel = access.ready && models.read && !modelBusy(s) && !s.modelWriting
    const visible = registered.filter(({ name, extension: rule }) => {
      if (rule) return available(rule, s)
      switch (name) {
        case 'help': case 'theme': case 'timestamps': case 'multiline': case 'settings': return true
        case 'new': case 'resume': return access.ready && !s.newSessionPending
        case 'model': return canSelectModel
        case 'effort': {
          const model = activeModel(s)
          return canSelectModel && models.effort && (!model || !!model.reasoningEfforts?.length)
        }
        case 'search': return access.ready && workspaceCan(s, 'contentSearch') && !!workspaceCwd(s)
        case 'compact': return access.idle && sessionCapability(s, 'compact')
        case 'rewind': return history.rewind
        case 'fork': return history.fork || history.forkClones
        case 'delete': return access.idle && !!s.cwd && canDeleteSessionDirectly(s)
        case 'rename': case 'copy': case 'export': return access.session
        case 'view-plan': return access.session && sessionCapability(s, 'sessionPlan')
        case 'context': case 'usage': case 'session-info': return access.session && !!sessionCommand(s, `/${name}`)
        default: return false
      }
    }).map((cmd): SlashCommand => {
      if (cmd.name === 'mcps' && (currentRuntime(s)?.capabilities.skillColonPrefix || currentRuntime(s)?.capabilities.catalogRuntimeScoped)) {
        return { ...cmd, aliases: undefined }
      }
      if (cmd.name === 'compact' && currentRuntime(s)?.capabilities.compactNoArgs) return { ...cmd, argHint: undefined }
      if (cmd.name !== 'fork') return cmd
      if (!history.forkClones && history.fork) {
        return { ...cmd, description: history.includesTurn ? '选择提问，复制至该轮结束，共用目录' : '选择提问，复制此前对话并回填提问，共用目录',
          ...(!history.worktree && { argHint: undefined, suggestArgs: undefined }),
          run: args => !args.trim() || args.trim() === '--no-worktree' ? openBranches() : cmd.run(args) }
      }
      if (history.worktree) return cmd
      return { ...cmd, description: '完整复制当前对话，共用目录', argHint: undefined, suggestArgs: undefined }
    })
    if (history.clone) visible.push({ name: 'clone', description: '完整复制当前分支，共用目录', run: () => useChatStore.getState().forkSession() })
    if (history.tree) visible.push({ name: 'tree', description: '查看会话分支树', run: () => openBranches('tree') })
    const qAccess = queueAccess(s)
    if (access.session && qAccess.writable && qAccess.clear) {
      const scope = workspaceScope(s)
      visible.push({
        name: 'clear-queue',
        description: '清空排队中的消息',
        run: async () => {
          let state = useChatStore.getState()
          if (workspaceScope(state) !== scope || !state.sessionId) return
          if (!queueAccess(state).writable || !queueAccess(state).clear) return
          let queue = usePromptQueue.getState()
          if (queue.sessionId !== state.sessionId && typeof queue.switchSession === 'function') {
            queue.switchSession(state.sessionId)
            queue = usePromptQueue.getState()
          }
          if (!queue.snapshotReady && typeof reconcileQueue === 'function') {
            await reconcileQueue()
            state = useChatStore.getState()
            if (workspaceScope(state) !== scope || !state.sessionId) return
            if (!queueAccess(state).writable || !queueAccess(state).clear) return
            queue = usePromptQueue.getState()
            if (queue.sessionId !== state.sessionId) return
          }
          if (queue.snapshotReady && queue.queue.length === 0) {
            useChatStore.setState({ statusText: '当前队列为空' })
            pushToast('当前队列为空', { type: 'info' })
            return
          }
          const beforeLen = queue.queue.length
          const hadUnsettled = !queue.snapshotReady || queue.queue.some(row => row.optimistic || row.uncertain || row.pending)
          queue.clear()
          if (hadUnsettled || beforeLen === 0) return
          const after = usePromptQueue.getState()
          if (after.queue.length === 0) {
            useChatStore.setState({ statusText: '已清空等待中的消息' })
            pushToast('已清空等待中的消息', { type: 'success' })
          } else if (after.queue.some(row => row.pending === '清空队列')) {
            useChatStore.setState({ statusText: '已请求清空队列' })
            pushToast('已请求清空队列', { type: 'info' })
          }
        },
      })
    }
    return visible
  }

  // Keep blocked entries out of the plain prompt fallback. In particular an
  // ambiguous bare skill must not execute the first fuzzy match by accident.
  function catalogClaims(token: string) {
    const items = catalog(useChatStore.getState(), 'commands')?.data
    return items?.some((item) => tokens(item).includes(token) || item.qualifiedName?.toLowerCase() === token ||
      item.invocation?.slice(1).toLowerCase() === token || (item.source === 'skill' && item.qualifiedName?.toLowerCase().endsWith(`:${token}`)))
  }

  function effectiveCommands(registered: SlashCommand[], send: (text: string, blocks?: ContentBlock[]) => void): SlashCommand[] {
    const state = useChatStore.getState()
    const access = commandAccess(state)
    if (state.guestIdentity) return []
    const out = localCommands(registered)
    if (access.discovery === 'none' || !access.prompt) return out
    const scope = workspaceScope(state)
    const items = catalog(state, 'commands')?.data ?? []
    const runtime = currentRuntime(state)
    const caps = runtime?.capabilities
    const claimed = reservedTokens(registered.filter(({ extension: rule }) => {
      if (rule?.key === 'host.goal' && caps?.nativeGoalCommand && !caps['host.goal'] &&
        items.some(item => item.source === 'runtime' && item.name === 'goal' && item.invocation === '/goal')) return false
      if (!rule || rule.key.startsWith('host.')) return true
      if (rule.when === 'prompt' && caps?.reservedPromptCommands === true) return true
      // Only the declaring provider or a declared catalog can claim a name.
      // Explicit denial and read-only grants still reserve the action and aliases.
      if (!runtime || (!rule.key.startsWith('catalog.') && !rule.key.startsWith(runtime.id + '.'))) return false
      return caps?.[rule.key] !== undefined || caps?.[rule.key + '.manage'] !== undefined
    }).map(cmd => (
      cmd.name === 'mcps' && (caps?.skillColonPrefix || caps?.catalogRuntimeScoped)
        ? { ...cmd, aliases: undefined }
        : cmd
    )))
    const skillSlot = runtimeFeatures(runtime?.id, state, caps)?.skillInput
    // Runtimes publishing /skill:name through command discovery alone still allow
    // skills unless catalog.skills is explicitly denied or block input is required.
    const authorized = !skillSlot || !!feature(state, 'skillInput') || (!skillSlot.blocks && caps?.[skillSlot.key] === undefined)
    const skills = items.filter(item => item.source === 'skill' && authorized && (!skillSlot?.blocks || item.id))
    const counts = new Map<string, number>()
    const qualifiedCounts = new Map<string, number>()
    for (const skill of skills) {
      const key = skill.name.toLowerCase()
      counts.set(key, (counts.get(key) ?? 0) + 1)
      const qualified = skill.qualifiedName?.toLowerCase()
      if (qualified) qualifiedCounts.set(qualified, (qualifiedCounts.get(qualified) ?? 0) + 1)
    }
    const native = items.filter((item) => item.source !== 'skill')
    for (const item of [...native, ...skills]) {
      const skill = item.source === 'skill'
      const key = item.name.toLowerCase()
      const qualify = skill && (claimed.has(key) || (counts.get(key) ?? 0) > 1)
      const qualified = item.qualifiedName && (qualifiedCounts.get(item.qualifiedName.toLowerCase()) ?? 0) > 1
        ? undefined : item.qualifiedName
      const name = qualify ? qualified : item.name
      if (!name?.trim() || claimed.has(name.toLowerCase())) continue
      const base = item.invocation ?? `/${item.name}`
      const invocation = qualify && base.slice(1).toLowerCase() === key ? `/${name}` : base
      const target = invocation.slice(1).toLowerCase()
      if (claimed.has(target)) continue
      claimed.add(name.toLowerCase())
      const aliases: string[] = []
      for (const alias of [...(item.aliases ?? []), qualified, invocation.slice(1)]) {
        if (!alias || claimed.has(alias.toLowerCase())) continue
        claimed.add(alias.toLowerCase())
        aliases.push(alias)
      }
      const disabled = item.enabled === false
      const label = skill ? `技能${item.scope ? ` · ${item.scope}` : ''}` : item.source === 'prompt' ? '提示模板' : '运行时命令'
      out.push({
        name, aliases, argHint: item.argHint, source: skill ? 'skill' : 'agent', disabled,
        id: item.id ?? `${item.source ?? 'runtime'}:${invocation}`,
        description: `${item.description || label}${disabled ? '（已停用）' : ''}`,
        run: (args, images) => {
          const current = useChatStore.getState()
          if (workspaceScope(current) !== scope || !commandAccess(current).prompt) return
          if (catalog(current, 'commands')?.data !== items) return
          if (disabled) {
            current.appendLocalEntry({ kind: 'error', text: `/${name} 已停用` })
            return
          }
          if (skill && skillSlot?.blocks) {
            const input = feature(current, 'skillInput')
            if (!input?.blocks || !item.id) return
            const blocks = input.blocks(item, args)
            send(blocks[0].text, [...blocks, ...(images ?? [])])
            return
          }
          const text = args ? `${invocation} ${args}` : invocation
          send(text, images?.length ? [{ type: 'text', text }, ...images] : undefined)
        },
      })
    }
    return out
  }

  return { openBranches, forInvocation, catalogClaims, effectiveCommands }
})

export const { openBranches, forInvocation, catalogClaims, effectiveCommands } = commandRuntimeFor()
