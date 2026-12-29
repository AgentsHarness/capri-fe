import { SESSION_PATH } from '../../types/session.generated'
import type { TransportCore } from '../../transport'
import { newIdempotencyKey } from '../../idempotency'

/** Grok-only permission rule reset (permission & plan switches use standard /api/session/set-mode). */
export const modesRpc = {
  async permissionsReset(this: TransportCore, sessionId?: string, idempotencyKey?: string): Promise<void> {
    const res = await this.fetch(this.url(SESSION_PATH.GrokModeReset), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sessionId ? { sessionId } : {}),
    }, { idempotencyKey: idempotencyKey ?? newIdempotencyKey() })
    const data = await res.json()
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || 'permissions reset failed')
    }
  },
}
