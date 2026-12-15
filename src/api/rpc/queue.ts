import type { QueueRequest } from '../types/session.payloads.generated'
import { SESSION_PATH } from '../types/session.generated'
import type { TransportCore } from '../transport'
import { postResult } from './core'
import { newIdempotencyKey } from '../idempotency'

/** server-authoritative 队列管理：增删改序、插话、暂存编辑、状态查询。 */
export const queueRpc = {
  async queueRemove(this: TransportCore,
    opts: { id: string; expectedVersion?: number; idempotencyKey?: string },
    sessionId: string,
  ): Promise<void> {
    const { idempotencyKey, ...params } = opts
    const body: QueueRequest = { id: params.id, expectedVersion: params.expectedVersion, sessionId }
    await postResult(this, SESSION_PATH.QueueRemove, body, {
      idempotencyKey: idempotencyKey ?? newIdempotencyKey(),
    })
  },

  async queueClear(this: TransportCore, sessionId: string, idempotencyKey?: string): Promise<void> {
    await postResult(this, SESSION_PATH.QueueClear, { sessionId } satisfies QueueRequest, {
      idempotencyKey: idempotencyKey ?? newIdempotencyKey(),
    })
  },

  async queueReorder(this: TransportCore, opts: { ids: string[]; idempotencyKey?: string }, sessionId: string): Promise<void> {
    const { idempotencyKey, ...params } = opts
    const body: QueueRequest = { ids: params.ids, sessionId }
    await postResult(this, SESSION_PATH.QueueReorder, body, {
      idempotencyKey: idempotencyKey ?? newIdempotencyKey(),
    })
  },

  async queueEdit(this: TransportCore,
    opts: { id: string; newText: string; expectedVersion?: number; idempotencyKey?: string },
    sessionId: string,
  ): Promise<void> {
    const { idempotencyKey, ...params } = opts
    const body: QueueRequest = { id: params.id, newText: params.newText, expectedVersion: params.expectedVersion, sessionId }
    await postResult(this, SESSION_PATH.QueueEdit, body, {
      idempotencyKey: idempotencyKey ?? newIdempotencyKey(),
    })
  },

  async queueInterject(this: TransportCore,
    opts: {
      id: string
      newText?: string
      expectedVersion?: number
      idempotencyKey?: string
    },
    sessionId: string,
  ): Promise<void> {
    const { idempotencyKey, ...params } = opts
    const body: QueueRequest = { id: params.id, newText: params.newText, expectedVersion: params.expectedVersion, sessionId }
    await postResult(this, SESSION_PATH.QueueInterject, body, {
      idempotencyKey: idempotencyKey ?? newIdempotencyKey(),
    })
  },

  async queueHoldEdit(this: TransportCore, opts: { id: string; idempotencyKey?: string }, sessionId: string): Promise<void> {
    const { idempotencyKey, ...params } = opts
    const body: QueueRequest = { id: params.id, sessionId }
    await postResult(this, SESSION_PATH.QueueHoldEdit, body, {
      idempotencyKey: idempotencyKey ?? newIdempotencyKey(),
    })
  },

  async queueReleaseEdit(this: TransportCore, opts: { id: string; idempotencyKey?: string }, sessionId: string): Promise<void> {
    const { idempotencyKey, ...params } = opts
    const body: QueueRequest = { id: params.id, sessionId }
    await postResult(this, SESSION_PATH.QueueReleaseEdit, body, {
      idempotencyKey: idempotencyKey ?? newIdempotencyKey(),
    })
  },

  async queueStatus(this: TransportCore,
    sessionId: string,
    cwd: string,
  ): Promise<{ queue?: Record<string, unknown> | null }> {
    const res = await this.fetch(this.url(SESSION_PATH.Queue), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, cwd } satisfies QueueRequest),
    })
    const data = await res.json()
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `queue status failed (${res.status})`)
    }
    return data
  },
}
