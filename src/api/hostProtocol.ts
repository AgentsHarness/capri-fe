import { CAPABILITY_VERSION } from './types/session.generated'
import type { AcpEvent, HostStatus } from './types/events'

export const upgradeMessage = `请升级 Host 至支持会话协议 v${CAPABILITY_VERSION} 的版本后重新连接。`

function supported(version?: number) {
  return typeof version === 'number' && Number.isSafeInteger(version) && version >= CAPABILITY_VERSION
}

// Guests viewing an archived session may receive only the device version.
export function supportsHost({ capabilityVersion, runtimes }: Pick<HostStatus, 'capabilityVersion' | 'runtimes'>) {
  return supported(capabilityVersion) && (runtimes == null ||
    Array.isArray(runtimes) && runtimes.every(info => supported(info?.capabilityVersion)))
}

// Mirror HostSnapshot.Hello: HTTP busy includes background sessions. Only the
// announced session's turn can keep the current conversation busy on reconnect.
export function hostHello(status: HostStatus): Extract<AcpEvent, { type: 'hello' }> {
  const { authMeta: _auth, sessionMeta: _session, mode: _mode, hubUrl: _hub, ...snapshot } = status
  const busy = !!snapshot.sessionId && Array.isArray(snapshot.roster) &&
    snapshot.roster.find(row => row?.sessionId === snapshot.sessionId)?.busy === true
  return { ...snapshot, type: 'hello', busy }
}
