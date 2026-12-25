import type { Transport } from '../../../api/client'
import type { RuntimeFeatures } from '../runtimeFeatures'

export function sessionMcp(transport: Transport, runtimeId: 'agy' | 'codex' | 'dsh' | 'opencode' | 'pi'): Pick<RuntimeFeatures, 'mcp' | 'manageMcp'> {
  const rpc = () => transport.providers[runtimeId]
  return {
    mcp: {
      key: `${runtimeId}.mcp`, session: true,
      list: (sessionId, cwd) => rpc().mcpList({ sessionId: sessionId!, cwd }),
    },
    manageMcp: {
      key: `${runtimeId}.mcp`, session: true, idle: true, manage: true, workspaceWrite: runtimeId === 'pi',
      toggle: (name, enabled, target) => rpc().changeMcp(target, { action: 'toggle', name, enabled }),
      toggleTool: runtimeId === 'codex' || runtimeId === 'pi'
        ? (name, tool, enabled, target) => rpc().changeMcp(target, { action: 'toggleTool', name, tool, enabled })
        : undefined,
    },
  }
}
