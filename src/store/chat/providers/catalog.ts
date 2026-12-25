import type { Transport } from '../../../api/client'
import type { RuntimeInfo } from '../../../api/rpc/runtimes'
import type { RuntimeFeatures } from '../runtimeFeatures'

const pluginActions = ['catalog.plugins.toggle', 'catalog.plugins.check', 'catalog.plugins.update'] as const

export function catalogPluginActions(id: string, caps: RuntimeInfo['capabilities'] = {}) {
  // Hosts predating per-action grants only advertised plugins.manage.
  if (!pluginActions.some(key => caps[key] !== undefined)) {
    if (id === 'agy') return ['catalog.plugins.toggle']
    if (id === 'opencode') return ['catalog.plugins.check', 'catalog.plugins.update']
  }
  return pluginActions.filter(key => caps[key])
}

/**
 * Default catalog features shared by runtimes that declare `catalog.*`
 * capabilities. Adding a new runtime with standard MCP / Plugins / Skills /
 * Agents / Hooks / Workflows requires zero frontend provider wiring.
 */
export function genericCatalogFeatures(transport: Transport, runtimeId: string, actions: readonly string[]): RuntimeFeatures {
  const rpc = () => transport.providers.catalog
  return {
    mcp: {
      key: 'catalog.mcp', session: true,
      list: (sessionId, cwd) => rpc().mcpList({ sessionId: sessionId!, cwd, runtimeId }),
    },
    manageMcp: {
      key: 'catalog.mcp', session: true, idle: true, manage: true,
      toggle: (name, enabled, target) => rpc().changeMcp(target ? { ...target, runtimeId } : undefined, { action: 'toggle', name, enabled }),
    },
    plugins: {
      key: 'catalog.plugins', session: true,
      load: (sessionId, cwd) => rpc().pluginsList({ sessionId, cwd, runtimeId }),
    },
    managePlugins: {
      key: 'catalog.plugins', session: true, manage: true, idle: true,
      toggle: actions.includes('catalog.plugins.toggle') ? params => rpc().togglePlugin({ ...params, runtimeId }) : undefined,
      checkUpdates: actions.includes('catalog.plugins.check') ? params => rpc().checkPluginUpdates({ ...params, runtimeId }) : undefined,
      update: actions.includes('catalog.plugins.update') ? params => rpc().updatePlugins({ ...params, runtimeId }) : undefined,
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
      load: (sessionId, cwd) => rpc().skillsList({ sessionId, cwd, runtimeId }),
    },
    manageSkills: {
      key: 'catalog.skills', session: true, manage: true, idle: true,
      toggle: params => rpc().toggleSkill({ ...params, runtimeId }),
    },
    agents: {
      key: 'catalog.agents', session: true,
      list: (cwd, sessionId) => rpc().agentsList({ sessionId: sessionId!, cwd, runtimeId }),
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
