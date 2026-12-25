import type { Transport } from '../../../api/client'
import type { RuntimeFeatures } from '../runtimeFeatures'
import { sessionMcp } from './mcp'

export function piFeatures(transport: Transport): RuntimeFeatures {
  return {
    ...sessionMcp(transport, 'pi'),
    plugins: {
      key: 'pi.plugins', session: true,
      load: (sessionId, cwd) => transport.providers.pi.pluginsList({ sessionId, cwd }),
    },
    managePlugins: {
      key: 'pi.packages', session: true, manage: true, idle: true, workspaceWrite: true,
      toggle: params => transport.providers.pi.togglePlugin(params),
    },
    skills: {
      key: 'pi.skills', session: true,
      load: (sessionId, cwd) => transport.providers.pi.skillsList({ sessionId, cwd }),
    },
    manageSkills: {
      key: 'pi.packages', session: true, manage: true, idle: true, workspaceWrite: true,
      toggle: params => transport.providers.pi.toggleSkill(params),
    },
    skillInput: { key: 'pi.skills', session: true, commandPrefix: 'skill:' },
  }
}
