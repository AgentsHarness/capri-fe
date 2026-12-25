import type { Transport } from '../../../api/client'
import type { RuntimeFeatures } from '../runtimeFeatures'
import { sessionMcp } from './mcp'

export function agyFeatures(transport: Transport): RuntimeFeatures {
  const rpc = () => transport.providers.agy
  return {
    ...sessionMcp(transport, 'agy'),
    plugins: {
      key: 'agy.plugins', session: true,
      load: (sessionId, cwd) => rpc().pluginsList({ sessionId, cwd }),
    },
    managePlugins: {
      key: 'agy.plugins', session: true, manage: true, idle: true,
      toggle: params => rpc().togglePlugin(params),
    },
    skills: {
      key: 'agy.skills', session: true,
      load: (sessionId, cwd) => rpc().skillsList({ sessionId, cwd }),
    },
    hooks: {
      key: 'agy.hooks', session: true,
      load: (sessionId, cwd) => rpc().hooksList({ sessionId, cwd }),
    },
  }
}
