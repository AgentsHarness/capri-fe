import { SESSION_PATH } from '../../types/session.generated'
import type { TransportCore } from '../../transport'
import { assertHubOk, postResult, readRpcJson, unwrapExtResult } from '../core'
import { newIdempotencyKey } from '../../idempotency'

export const actionsRpc = {
  /**
   * POST /api/extensions/grok/restart — 用户显式重启当前选中 host 的 agent
   * 进程：杀旧进程、清 host 状态、重新 boot、恢复上次会话。host 从不
   * 自动重启 agent（假设 agent 可靠，传输/扫描失败只报错）——这是
   * 唯一的重启通道。mode-aware：local 模式同源本机；hub 模式经
   * ?host= 中继到选中 host。
   * 杀进程 + boot（host 侧 2min 上限）+ 恢复会话可能超过默认 30s
   * fetch 超时，这里给足 120s。在飞回合会被中断且不重试。
   */
  async restartAgent(this: TransportCore, idempotencyKey?: string): Promise<void> {
    const res = await this.fetch(
      this.url(SESSION_PATH.GrokRestart),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      },
      { timeoutMs: 120_000, idempotencyKey: idempotencyKey ?? newIdempotencyKey() },
    )
    assertHubOk(res, await readRpcJson(res), 'agent restart failed')
  },

  async billing(this: TransportCore, sessionId?: string): Promise<import('../../types').BillingConfigResponse> {
    const res = await this.fetch(this.url(SESSION_PATH.GrokBilling), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(sessionId ? { sessionId } : {}),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `billing failed (${res.status})`)
    }
    const result = data.result ?? {}
    return result && typeof result === 'object' ? result : {}
  },

  async btw(this: TransportCore, opts: { question: string; sessionId?: string }): Promise<unknown> {
    // sessionId 可选：显式给出时透传（/btw 问答始终落在发起会话上，即使
    // 浏览器已切到别的会话）；缺省省略该键 → host 沿用活动会话。
    const body: Record<string, unknown> = { question: opts.question }
    if (opts.sessionId) body.sessionId = opts.sessionId
    return unwrapExtResult(await postResult(this, SESSION_PATH.GrokBtw, body))
  },
}
