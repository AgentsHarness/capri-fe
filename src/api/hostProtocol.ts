import { CAPABILITY_VERSION } from './types/session.generated'
import type { HostStatus } from './types/events'

export const upgradeMessage = `请升级 Host 至支持会话协议 v${CAPABILITY_VERSION} 的版本后重新连接。`

function supported(version?: number) {
  return typeof version === 'number' && Number.isSafeInteger(version) && version >= CAPABILITY_VERSION
}

// Guests viewing an archived session may receive only the device version.
export function supportsHost({ capabilityVersion, runtimes }: Pick<HostStatus, 'capabilityVersion' | 'runtimes'>) {
  return supported(capabilityVersion) && (runtimes == null ||
    Array.isArray(runtimes) && runtimes.every(info => supported(info?.capabilityVersion)))
}
