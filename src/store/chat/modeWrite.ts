import { transport } from '../../api/client'

// Only a definitive refusal of the spelling justifies issuing a different
// request. Timeout, missing session, transport and authorization errors stop.
export async function setAlwaysApprove(sessionId: string | undefined, current: () => boolean) {
  for (const mode of ['always-approve', 'always_approve', 'yolo']) {
    if (!current()) return false
    try {
      await transport.setMode(mode, sessionId)
      return true
    } catch (error) {
      if ((error as { httpStatus?: number })?.httpStatus !== 400) throw error
    }
  }
  return false
}
