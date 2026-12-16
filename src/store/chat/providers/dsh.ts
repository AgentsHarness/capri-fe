import { transport } from '../../../api/client'
import type { RuntimeFeatures } from '../runtimeFeatures'

export const dshFeatures: RuntimeFeatures = {
  mcp: {
    key: 'dsh.mcp', session: true,
    list: (sessionId, cwd) => transport.providers.dsh.mcpList({ sessionId: sessionId!, cwd }),
  },
  mcpResource: { key: 'dsh.mcp', session: true, read: params => transport.providers.dsh.mcpRead(params) },
  agents: {
    key: 'dsh.agents', session: true,
    list: (cwd, sessionId) => transport.providers.dsh.agentsList({ sessionId: sessionId!, cwd }),
  },
  plugins: {
    key: 'dsh.plugins', session: true,
    load: (sessionId, cwd) => transport.providers.dsh.pluginsList({ sessionId, cwd }),
  },
  workflows: {
    key: 'dsh.workflows', session: true,
    load: (sessionId, cwd) => transport.providers.dsh.workflowsList({ sessionId, cwd }),
  },
  skillInput: { key: 'dsh.skills', session: true },
  team: {
    key: 'dsh.team', session: true,
    read: target => transport.providers.dsh.team(target),
  },
  manageTeam: {
    key: 'dsh.team', session: true, manage: true,
    update: (target, change, key) => transport.providers.dsh.updateTeam(target, change, key),
  },
  skills: {
    key: 'dsh.skills', session: true,
    load: (sessionId, cwd) => transport.providers.dsh.skillsList({ sessionId, cwd }),
  },
}
