import type { Transport } from '../../../api/client'
import type { RuntimeFeatures } from '../runtimeFeatures'
import { sessionMcp } from './mcp'

export function opencodeFeatures(transport: Transport): RuntimeFeatures {
  const rpc = () => transport.providers.opencode
  return {
    ...sessionMcp(transport, 'opencode'),
    plugins: {
      key: 'opencode.plugins', session: true,
      load: (sessionId, cwd) => rpc().pluginsList({ sessionId, cwd }),
    },
    skills: {
      key: 'opencode.skills', session: true,
      load: (sessionId, cwd) => rpc().skillsList({ sessionId, cwd }),
    },
    agents: {
      key: 'opencode.agents', session: true,
      list: (cwd, sessionId) => rpc().agentsList({ sessionId: sessionId!, cwd }),
    },
  }
}
