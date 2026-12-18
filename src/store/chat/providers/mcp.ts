import { transport } from '../../../api/client'
import type { RuntimeFeatures } from '../runtimeFeatures'

export function sessionMcp(runtimeId: 'codex' | 'dsh' | 'pi'): Pick<RuntimeFeatures, 'mcp' | 'mcpResource' | 'mcpCall' | 'manageMcp' | 'mcpAuth'> {
  const rpc = () => transport.providers[runtimeId]
  return {
    mcp: {
      key: `${runtimeId}.mcp`, session: true,
      list: (sessionId, cwd) => rpc().mcpList({ sessionId: sessionId!, cwd }),
    },
    mcpResource: { key: `${runtimeId}.mcp`, session: true, read: params => rpc().mcpRead(params) },
    mcpCall: {
      key: `${runtimeId}.mcp.call`, session: true, idle: true, workspaceWrite: runtimeId === 'pi',
      call: params => rpc().mcpCall(params),
    },
    manageMcp: {
      key: `${runtimeId}.mcp`, session: true, idle: true, manage: true, workspaceWrite: runtimeId === 'pi',
      toggle: (name, enabled, target) => rpc().changeMcp(target, { action: 'toggle', name, enabled }),
      toggleTool: runtimeId === 'codex' || runtimeId === 'pi'
        ? (name, tool, enabled, target) => rpc().changeMcp(target, { action: 'toggleTool', name, tool, enabled })
        : undefined,
      add: (server, target) => rpc().changeMcp(target, { ...server, action: 'add' }),
      remove: (name, target) => rpc().changeMcp(target, { action: 'remove', name }),
    },
    mcpAuth: {
      key: `${runtimeId}.mcp.auth`, session: true,
      login: (name, target) => rpc().loginMcp(target, name),
    },
  }
}
