import type { Transport } from '../../../api/client'
import type { RuntimeInfo } from '../../../api/rpc/runtimes'
import type { RuntimeFeatures } from '../runtimeFeatures'

export const catalogFeatureKeys = [
  'catalog.plugins.toggle',
  'catalog.plugins.check',
  'catalog.plugins.update',
  'catalog.mcp.toggleTool',
  'catalogRuntimeScoped',
  'catalogWorkspaceWrite',
  'skillBlockInput',
  'skillColonPrefix',
] as const

/**
 * Default catalog features shared by runtimes that declare `catalog.*`
 * capabilities. All runtime behavior variations (runtime-scoped catalogs,
 * workspace writes, tool toggling, skill encoding) are driven by capabilities.
 */
export function genericCatalogFeatures(transport: Transport, runtimeId: string, caps: RuntimeInfo['capabilities'] = {}): RuntimeFeatures {
  const rpc = () => transport.providers.catalog
  const runtimeScoped = caps.catalogRuntimeScoped === true
  const workspaceWrite = caps.catalogWorkspaceWrite === true
  const session = runtimeScoped ? undefined : true
  return {
    mcp: {
      key: 'catalog.mcp', session,
      list: (sessionId, cwd) => rpc().mcpList({ ...(sessionId ? { sessionId } : {}), cwd, runtimeId }),
    },
    manageMcp: {
      key: 'catalog.mcp', session: true, idle: session, manage: true, workspaceWrite: workspaceWrite || undefined,
      toggle: (name, enabled, target) => rpc().changeMcp({ ...target, runtimeId }, { action: 'toggle', name, enabled }),
      toggleTool: caps['catalog.mcp.toggleTool']
        ? (name, tool, enabled, target) => rpc().changeMcp({ ...target, runtimeId }, { action: 'toggleTool', name, tool, enabled })
        : undefined,
    },
    plugins: {
      key: 'catalog.plugins', session,
      load: (sessionId, cwd) => rpc().pluginsList({ ...(sessionId ? { sessionId } : {}), cwd, runtimeId }),
    },
    managePlugins: {
      key: 'catalog.plugins', session: true, manage: true, idle: true, workspaceWrite: workspaceWrite || undefined,
      toggle: caps['catalog.plugins.toggle'] ? params => rpc().togglePlugin({ ...params, runtimeId }) : undefined,
      checkUpdates: caps['catalog.plugins.check'] ? params => rpc().checkPluginUpdates({ ...params, runtimeId }) : undefined,
      update: caps['catalog.plugins.update'] ? params => rpc().updatePlugins({ ...params, runtimeId }) : undefined,
    },
    changes: {
      key: 'catalog.changes', session: true,
      load: (sessionId, cwd) => rpc().sessionChanges({ sessionId, cwd, runtimeId }),
    },
    permissions: {
      key: 'catalog.permissions', session: true,
      list: (sessionId, cwd) => rpc().permissionsList({ sessionId, cwd, runtimeId }),
    },
    managePermissions: {
      key: 'catalog.permissions', session: true, manage: true,
      remove: (sessionId, id, cwd) => rpc().managePermissions({ sessionId, cwd, runtimeId }, { action: 'remove', id }),
      update: (sessionId, id, patch, cwd) => rpc().managePermissions({ sessionId, cwd, runtimeId }, { action: 'update', id, ...patch }),
      clearSession: (sessionId, cwd) => rpc().managePermissions({ sessionId, cwd, runtimeId }, { action: 'clearSession' }),
    },
    skills: {
      key: 'catalog.skills', session: true,
      load: (sessionId, cwd) => rpc().skillsList({ sessionId, cwd, runtimeId }, caps.skillBlockInput ? { requireId: true } : undefined),
    },
    manageSkills: {
      key: 'catalog.skills', session: true, manage: true, idle: true, workspaceWrite: workspaceWrite || undefined,
      toggle: params => rpc().toggleSkill({ ...params, runtimeId }),
    },
    skillInput: {
      key: 'catalog.skills', session: true,
      ...(caps.skillColonPrefix ? { commandPrefix: 'skill:' } : {}),
      ...(caps.skillBlockInput
        ? {
            blocks: (skill, args) => [
              { type: 'text', text: ['$' + skill.name, args].filter(Boolean).join(' ') },
              { type: 'skill', name: skill.name, id: skill.id },
            ],
          }
        : {}),
    },
    agents: {
      key: 'catalog.agents', session,
      list: (cwd, sessionId) => rpc().agentsList({ ...(sessionId ? { sessionId } : {}), cwd, runtimeId }),
    },
    manageAgents: {
      key: 'catalog.agents', session, manage: true,
      setDefault: name => rpc().agentsManage({ runtimeId }, { action: 'setDefault', name }),
      toggle: (name, enabled) => rpc().agentsManage({ runtimeId }, { action: 'toggle', name, enabled }),
    },
    hooks: {
      key: 'catalog.hooks', session: true,
      load: (sessionId, cwd) => rpc().hooksList({ sessionId, cwd, runtimeId }),
    },
    manageHooks: {
      key: 'catalog.hooks', session: true, manage: true,
      change: (sessionId, hook) => rpc().changeHook(sessionId, hook, runtimeId),
    },
    workflows: {
      key: 'catalog.workflows', session: true,
      load: (sessionId, cwd) => rpc().workflowsList({ sessionId, cwd, runtimeId }),
    },
    manageWorkflows: {
      key: 'catalog.workflows', session: true, manage: true,
      control(name, action) {
        const verb = action === 'pause' ? '暂停' : action === 'resume' ? '恢复' : '停止'
        return {
          prompt: `请${verb}工作流 ${name}（用 workflow 工具的 ${action}）`,
          status: `工作流「${name}」${verb}指令已发送（等待 workflow_updated 校正）`,
        }
      },
    },
    inbox: {
      key: 'catalog.inbox', session: true,
      list: (sessionId, cwd) => rpc().inboxList({ sessionId, cwd, runtimeId }),
    },
    manageInbox: {
      key: 'catalog.inbox', session: true, manage: true,
      setDelivery: (sessionId, id, delivery, cwd) => rpc().inboxSetDelivery({ sessionId, cwd, runtimeId }, id, delivery),
      cancel: (sessionId, id, cwd) => rpc().inboxCancel({ sessionId, cwd, runtimeId }, id),
    },
    runtimeSettings: {
      key: 'catalog.settings',
      read: () => rpc().settingsRead({ runtimeId }),
    },
  }
}
