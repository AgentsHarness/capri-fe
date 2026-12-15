import { transport } from '../../../api/client'
import type { RuntimeFeatures } from '../runtimeFeatures'

export const dshFeatures: RuntimeFeatures = {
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
