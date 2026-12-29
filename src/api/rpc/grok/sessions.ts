import { SESSION_PATH } from '../../types/session.generated'
import type { TransportCore } from '../../transport'
import { newIdempotencyKey } from '../../idempotency'

export const sessionsRpc = {
  async recap(this: TransportCore, auto: boolean, sessionId: string, idempotencyKey?: string) {
    const res = await this.fetch(this.url(SESSION_PATH.GrokRecap), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        auto,
        sessionId,
      }),
    }, { idempotencyKey: idempotencyKey ?? newIdempotencyKey() })
    const data = await res.json()
    if (!res.ok || data.ok === false) throw new Error(data.error || 'recap failed')
    return data
  },

  async schedulerDelete(this: TransportCore, sessionId: string, taskId: string, idempotencyKey?: string) {
    const res = await this.fetch(this.url(SESSION_PATH.GrokSchedulerDelete), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, taskId }),
    }, { idempotencyKey: idempotencyKey ?? newIdempotencyKey() })
    const data = await res.json()
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || 'scheduler delete failed')
    }
    return data
  },
}
