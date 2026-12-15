import type { RuntimeInfo } from '../api/rpc/runtimes'
import { CAPABILITY_VERSION } from '../api/types/session.generated'

export function runtimeInfo(id = 'grok', capabilities: Record<string, boolean> = {}): RuntimeInfo {
  return { id, name: id, available: true, capabilityVersion: CAPABILITY_VERSION, capabilities }
}

export function connectedRuntime(id = 'grok', capabilities: Record<string, boolean> = {}) {
  return { hostId: 'h', runtimeHost: 'h', runtimeChoice: id, runtimes: [runtimeInfo(id, capabilities)] }
}
