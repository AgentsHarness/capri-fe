import type { InterjectRequest } from '../types/session.payloads.generated'
import { SESSION_PATH } from '../types/session.generated'
import type { TransportCore } from '../transport'
import { unwrapExtResult, postResult } from './core'
import { newIdempotencyKey } from '../idempotency'

/** busy 期间的辅助输入：interject 插话。 */
export const assistRpc = {
  async interject(this: TransportCore, opts: Pick<InterjectRequest, 'sessionId' | 'text'> & { idempotencyKey?: string }): Promise<unknown> {
    const { idempotencyKey, ...body } = opts
    return unwrapExtResult(
      await postResult(this, SESSION_PATH.Interject, body, {
        idempotencyKey: idempotencyKey ?? newIdempotencyKey(),
      }),
    )
  },
}
