import type { Transport } from '../../../api/client'
import type { RuntimeFeatures } from '../runtimeFeatures'

export function dshFeatures(transport: Transport): RuntimeFeatures {
  return {
    team: {
      key: 'dsh.team', session: true,
      read: target => transport.providers.dsh.team(target),
    },
    manageTeam: {
      key: 'dsh.team', session: true, manage: true,
      update: (target, change, key) => transport.providers.dsh.updateTeam(target, change, key),
    },
  }
}
