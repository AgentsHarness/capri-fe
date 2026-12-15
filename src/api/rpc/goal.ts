import { SESSION_PATH } from '../types/session.generated'
import type { TransportCore } from '../transport'
import { newIdempotencyKey } from '../idempotency'

/** goal 跟踪控制（host 拥有 goal 引擎，/api/host/goal/* 端点）。 */
export const goalRpc = {
  async goalSet(this: TransportCore, objective: string, tokenBudget: number | undefined, sessionId: string, idempotencyKey?: string) {
    const res = await this.fetch(this.url(SESSION_PATH.HostGoalSet), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        objective,
        ...(tokenBudget && tokenBudget > 0 ? { tokenBudget } : {}),
        sessionId,
      }),
    }, { idempotencyKey: idempotencyKey ?? newIdempotencyKey() })
    const data = await res.json()
    if (!res.ok || data.ok === false) throw new Error(data.error || 'goal set failed')
    return data
  },

  async goalStatus(this: TransportCore, sessionId: string) {
    const res = await this.fetch(this.url(SESSION_PATH.HostGoalStatus), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId }),
    })
    const data = await res.json()
    if (!res.ok || data.ok === false) throw new Error(data.error || 'goal status failed')
    return data
  },

  async goalPause(this: TransportCore, sessionId: string, idempotencyKey?: string) {
    const res = await this.fetch(this.url(SESSION_PATH.HostGoalPause), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId }),
    }, { idempotencyKey: idempotencyKey ?? newIdempotencyKey() })
    const data = await res.json()
    if (!res.ok || data.ok === false) throw new Error(data.error || 'goal pause failed')
    return data
  },

  async goalResume(this: TransportCore, sessionId: string, idempotencyKey?: string) {
    const res = await this.fetch(this.url(SESSION_PATH.HostGoalResume), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId }),
    }, { idempotencyKey: idempotencyKey ?? newIdempotencyKey() })
    const data = await res.json()
    if (!res.ok || data.ok === false) throw new Error(data.error || 'goal resume failed')
    return data
  },

  async goalClear(this: TransportCore, sessionId: string, idempotencyKey?: string) {
    const res = await this.fetch(this.url(SESSION_PATH.HostGoalClear), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId }),
    }, { idempotencyKey: idempotencyKey ?? newIdempotencyKey() })
    const data = await res.json()
    if (!res.ok || data.ok === false) throw new Error(data.error || 'goal clear failed')
    return data
  },
}
