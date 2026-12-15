import { SESSION_PATH } from '../types/session.generated'
import type { TransportCore } from '../transport'
import { newIdempotencyKey } from '../idempotency'

/**
 * set-model / set-default-model 共用的请求体：空的可选字段不发送，
 * contextWindow 只在正数时带（0 / 负值等同未指定）。
 */
export function modelPatchBody(
  modelId: string,
  reasoningEffort?: string,
  sessionId?: string,
  contextWindow?: number,
): Record<string, unknown> {
  return {
    modelId,
    ...(reasoningEffort ? { reasoningEffort } : {}),
    ...(sessionId ? { sessionId } : {}),
    ...(contextWindow && contextWindow > 0 ? { contextWindow } : {}),
  }
}

export const toolsRpc = {
  async terminalBackground(this: TransportCore, terminalId: string, idempotencyKey?: string, sessionId?: string): Promise<void> {
    const res = await this.fetch(this.url(SESSION_PATH.TerminalBackground), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ terminalId, sessionId }),
    }, { idempotencyKey: idempotencyKey ?? newIdempotencyKey() })
    const data = await res.json()
    if (!res.ok || data?.ok !== true) {
      throw new Error(data?.error || `terminal background failed (${res.status})`)
    }
  },

  /**
   * POST /api/set-model. Resolves with a `warning` when the switch only
   * half-applied — the model changed but the reasoning effort was refused by
   * the agent. Still a success (the session is on the new model), so callers
   * must surface the text rather than treat it as a failure.
   */
  async setModel(
    this: TransportCore,
    modelId: string,
    reasoningEffort: string | undefined,
    sessionId: string,
    contextWindow?: number,
    idempotencyKey?: string,
  ): Promise<{ warning?: string; models?: import('./runtimes').RuntimeModels }> {
    const res = await this.fetch(this.url(SESSION_PATH.SetModel), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(modelPatchBody(modelId, reasoningEffort, sessionId, contextWindow)),
    }, { idempotencyKey: idempotencyKey ?? newIdempotencyKey() })
    const data = await res.json()
    if (!res.ok || data.ok === false) throw new Error(data.error || 'set model failed')
    return { ...(typeof data.warning === 'string' && data.warning ? { warning: data.warning } : {}),
      ...(Array.isArray(data.models?.availableModels) ? { models: data.models } : {}) }
  },
}
