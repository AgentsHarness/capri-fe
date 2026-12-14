import { describe, expect, it, vi } from 'vitest'
import type { TransportCore } from '../transport'
import { queueRpc } from './queue'

describe('queue mutation identity', () => {
  it.each([0, 1, 2])('preserves version %d and replays the same URI, payload and key', async expectedVersion => {
    const fetch = vi.fn(async () => Response.json({ ok: true }))
    const client = { fetch, url: (path: string) => path } as unknown as TransportCore
    const opts = { expectedVersion, id: 'p', idempotencyKey: 'same' }
    for (let i = 0; i < 2; i++) {
      await queueRpc.queueEdit.call(client, { ...opts, newText: 'updated' }, 'opaque')
    }
    expect(fetch.mock.calls[0]).toEqual(fetch.mock.calls[1])
    expect(fetch).toHaveBeenCalledWith('/api/queue/edit', expect.objectContaining({
      body: JSON.stringify({ id: 'p', newText: 'updated', expectedVersion, sessionId: 'opaque' }),
    }), { idempotencyKey: 'same' })
    for (const action of ['queueRemove', 'queueInterject'] as const) {
      await queueRpc[action].call(client, opts, 'opaque')
      expect(fetch).toHaveBeenLastCalledWith(expect.any(String), expect.objectContaining({
        body: JSON.stringify({ id: 'p', expectedVersion, sessionId: 'opaque' }),
      }), { idempotencyKey: 'same' })
    }
  })
})
