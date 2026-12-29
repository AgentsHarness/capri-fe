import type { CancelRequest, ClientResponse, PromptRequest, RecoverStallRequest } from '../types/session.payloads.generated'
import type { TransportCore } from '../transport'
import { AgentTurnError } from '../transport'
import { assertRpcOk, postResult, readRpcJson } from './core'
import type { ContentBlock, PendingReq } from '../types'
import { SESSION_PATH } from '../types/session.generated'

import { DEFAULT_FETCH_TIMEOUT_MS } from '../local/types'
import { newIdempotencyKey } from '../idempotency'

/**
 * requestId → 首次应答用的幂等键 + 请求指纹。权限/客户端请求应答失败时
 * 卡片会保留供重试（store 的 respondPermission / respondXai），同一个
 * payload 的重试必须沿用同一个键，否则 host 会把同一张卡执行两次；
 * 用户改点别的选项（payload 变了）则必须换新键——同键不同 body 会被
 * host 判成 409 conflict。成功即注销；上限防止长会话里反复失败的卡片
 * 无限累积。
 */
type ResponseKey = { fingerprint: string; key: string }
const responseKeys = new Map<string, ResponseKey>()

function respondKey(requestId: string, fingerprint: string, explicit?: string): string {
  if (explicit) return explicit
  const hit = responseKeys.get(requestId)
  if (hit && hit.fingerprint === fingerprint) return hit.key
  const key = newIdempotencyKey()
  if (responseKeys.size >= 64) {
    const oldest = responseKeys.keys().next().value
    if (oldest !== undefined) responseKeys.delete(oldest)
  }
  responseKeys.set(requestId, { fingerprint, key })
  return key
}

type ResponseTarget = Pick<PendingReq, 'requestId' | 'sessionId' | 'receivedAt' | 'interactionKind'>
type ClientAnswer = { result: Record<string, unknown> } | { error: string }

/** 回合控制：发送 prompt、取消回合、权限/转发请求应答。 */
export const promptRpc = {
  async promptStatus(this: TransportCore, hostId: string, sessionId: string, promptId: string) {
    const res = await this.fetch(this.url(SESSION_PATH.PromptStatus), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, promptId }),
    }, { idempotencyKey: promptId + ':status', timeoutMs: 6000 })
    const data = await readRpcJson(res) as Record<string, unknown> | undefined
    if (res.ok && data?.ok === true && data.hostId === hostId && data.sessionId === sessionId &&
        data.promptId === promptId && (data.state === 'accepted' || data.state === 'running' || data.state === 'finished')) {
      return data.state
    }
    return 'unknown' as const
  },

  /**
   * POST /api/prompt — host 受理即返回：校验通过（含显式会话存在性）
   * 立即回 200 {ok:true}，不等回合结束。回合结果（成功 / 失败 / 取消 + meta）
   * 全部经 live 通道（SSE/WS）的 done / error / cancelled 事件送达；本响应
   * 只表示受理。
   *
   * `sessionId`（必填）：按会话发 prompt。
   * host bridge 是多会话的——带着目标 sessionId 的 prompt 会在那个会话
   * 里跑（可与当前 active 会话的回合并行），用于后台队列投递。
   *
   * `promptId`（可选，server-authoritative 队列）：有则作为 HTTP body
   * 的 `meta.promptId` 发出（host `promptBody.Meta` json:"meta"；host 再
   * 把它写成 agent 侧 session/prompt 的 `_meta.promptId`）。agent 从
   * promptId 提取 queue_meta 插进权威队列（busy 排队、回合结束自动 pop；
   * idle 直接运行），经 x.ai/queue/changed 广播回显。TUI pager 同款
   * wire（prompt_request_meta）。注意：HTTP 层键名是 `meta`（不是
   * `_meta`）——错写成 `_meta` 会被 host 静默丢弃，agent 自造 id，本地
   * 乐观行与广播行对不上就会在队列里显示成两条。busy 时仍可能 409
   * （竞态）——调用方（promptQueue.enqueue）渲染错误行、行保留手动重发。
   *
   * 失败分类：本响应只携带"受理前"的错误——参数校验 400、显式未知
   * 会话 404、网络级失败（fetch 拒绝 = host 不可达，保持普通 Error）。
   * 回合级失败（agent 拒绝如模型 API 400、传输中断）不走 HTTP，由 live
   * 通道的 error 事件（带 sessionId + source）送达。
   */
  async prompt(this: TransportCore,
    blocks: ContentBlock[],
    opts: { sessionId: string; timeoutMs?: number; promptId?: string; steer?: boolean; questionTimeoutSecs?: number },
  ): Promise<void | 'replayed'> {
    const body: PromptRequest = { blocks, sessionId: opts.sessionId }
    // Host JSON 键是 `meta`（http.go promptBody），再转发为 agent `_meta`。
    if (opts.promptId) body.meta = { promptId: opts.promptId, ...(opts.steer ? { streamingBehavior: 'steer' } : {}) }
    if (opts.questionTimeoutSecs !== undefined) {
      body.meta = { ...body.meta, questionTimeoutSecs: opts.questionTimeoutSecs }
    }
    const res = await this.fetch(
      this.url(SESSION_PATH.Prompt),
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
      {
        // 受理响应毫秒级返回；默认上限只用来兜底死 relay。
        timeoutMs: opts.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS,
        // promptId 就是这条 prompt 的幂等身份：同一条消息的重发（含
        // 降级行手动重发 / 队列重投）沿用同一个键，host 只执行一次。
        idempotencyKey: opts.promptId ?? newIdempotencyKey(),
      },
    )
    const data = (await res.json().catch(() => null)) as Record<string, unknown> | null
    const mismatch = (data?.sessionId != null && data.sessionId !== opts.sessionId) ||
      (opts.promptId && data?.promptId != null && data.promptId !== opts.promptId)
    if (!res.ok || data?.ok !== true || mismatch) {
      const missingReceipt = res.ok && data?.ok !== false
      throw new AgentTurnError(
        res.status === 502 ? 'unreachable' : 'rejected',
        typeof data?.error === 'string' && data.error
          ? data.error
          : missingReceipt ? '没有收到有效的受理回执' : `prompt failed (${res.status})`,
        res.status,
        missingReceipt ? 'unknown' : typeof data?.code === 'string' ? data.code : undefined,
      )
    }
    if (data.replayed === true) return 'replayed'
  },

  /**
   * Cancel the running turn (POST /api/cancel). The agent defaults
   * `_meta.cancelSubagents` to TRUE when the flag is absent — a bare
   * cancel would silently stop every running subagent. Like the TUI
   * (xai-grok-pager always serializes the flag on session/cancel), the
   * FE sends it explicitly: `true` stops subagents too (cancel panel
   * "Stop running" / rewind), `false` keeps them running (send-now,
   * Ctrl+C, "Always continue" preference).
   */
  async cancel(this: TransportCore, opts: { cancelSubagents?: boolean; idempotencyKey?: string }, sessionId: string): Promise<void> {
    const res = await this.fetch(this.url(SESSION_PATH.Cancel), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        cancelSubagents: opts.cancelSubagents ?? false,
        sessionId,
      } satisfies CancelRequest),
    }, { idempotencyKey: opts.idempotencyKey ?? newIdempotencyKey() })
    const data = await readRpcJson(res)
    // Empty/invalid success bodies remain valid for this command-style RPC;
    // non-2xx and explicit {ok:false} responses must still reach callers.
    assertRpcOk(res, data, 'cancel failed')
  },

  async recoverStall(this: TransportCore, request: RecoverStallRequest): Promise<void> {
    await postResult(this, SESSION_PATH.RecoverStall, request, {
      idempotencyKey: newIdempotencyKey(), timeoutMs: 45_000,
    })
  },

  async respondClientRequest(this: TransportCore, target: ResponseTarget, answer: ClientAnswer, idempotencyKey?: string) {
    const body = JSON.stringify({ ...target, ...answer } satisfies ClientResponse)
    const url = this.url(SESSION_PATH.Respond)
    const identity = JSON.stringify([url, target])
    const res = await this.fetch(url, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
    }, { idempotencyKey: respondKey(identity, body, idempotencyKey) })
    const data = await readRpcJson(res) as Record<string, unknown> | undefined
    if (!res.ok || data?.ok !== true) {
      throw new AgentTurnError('rejected', typeof data?.error === 'string' ? data.error : `应答未确认 (${res.status})`,
        res.status, res.ok && data?.ok !== false ? 'unknown' : typeof data?.code === 'string' ? data.code : undefined)
    }
    if (responseKeys.get(identity)?.fingerprint === body) responseKeys.delete(identity)
  },
}
