import { transport } from '../../../api/client'
import type { RuntimeFeatures } from '../runtimeFeatures'
import { sessionMcp } from './mcp'

export const piFeatures: RuntimeFeatures = {
  ...sessionMcp('pi'),
  plugins: {
    key: 'pi.plugins', session: true,
    load: (sessionId, cwd) => transport.providers.pi.pluginsList({ sessionId, cwd }),
  },
  skills: {
    key: 'pi.skills', session: true,
    load: (sessionId, cwd) => transport.providers.pi.skillsList({ sessionId, cwd }),
  },
  skillInput: { key: 'pi.skills', session: true, commandPrefix: 'skill:' },
}
