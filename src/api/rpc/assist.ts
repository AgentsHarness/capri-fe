import { SESSION_PATH } from '../types/session.generated'
import type { TransportCore } from '../transport'
import { unwrapExtResult, postResult } from './core'
import { newIdempotencyKey } from '../idempotency'

/** busy 期间的辅助输入：/btw 小话、interject 插话。 */
export const assistRpc = {
  async btw(this: TransportCore, opts: { question: string; sessionId?: string }): Promise<unknown> {
    // sessionId 可选：显式给出时透传（/btw 问答始终落在发起会话上，即使
    // 浏览器已切到别的会话）；缺省省略该键 → host 沿用活动会话。
    const body: Record<string, unknown> = { question: opts.question }
    if (opts.sessionId) body.sessionId = opts.sessionId
    return unwrapExtResult(await postResult(this, SESSION_PATH.GrokBtw, body))
  },

  async interject(this: TransportCore, opts: { text: string; sessionId: string; idempotencyKey?: string }): Promise<unknown> {
    const { idempotencyKey, ...body } = opts
    return unwrapExtResult(
      await postResult(this, SESSION_PATH.Interject, body, {
        idempotencyKey: idempotencyKey ?? newIdempotencyKey(),
      }),
    )
  },
}
