import {
  SessionPhaseValues, type LoadRequest, type RenameRequest, type SessionConfig,
  type ArchiveChange, type NativeSearchRequest, type NativeSessionHit,
  type SessionStateResponse, type Target, type UpdatesRequest,
} from '../types/session.payloads.generated'
import { SESSION_PATH } from '../types/session.generated'
import { parseSessionStats } from './sessionStats'
import type { TransportCore } from '../transport'
import type { SessionHistoryPage, SessionHistoryProjected } from '../types'
import { assertRpcOk, findObjectField, pickSummaryActivityAt, readRpcJson, requireRpcObject, unwrapExtResult, postResult } from './core'
import { idempotentBody, newIdempotencyKey } from '../idempotency'
import type {
  HostStatus,
  SessionInfo,
  SessionInfoDetail,
  SessionState,
  SessionStats,
  SessionUsageData,
  SessionUsageModel,
  WorkspaceGroup,
  WorkspaceSummary,
} from '../types'

/**
 * 解析一条 session summary 的 wire 对象（workspace-list 与
 * workspace-list-recent 共用）。无有效 id 返回 null（跳过该行）。
 * 无 session_summary 时不设 title：列表 UI 按无标题渲染
 * （"New Chat" + 右侧 12 位 id 前缀），而不是把 id 前缀冒充成标题
 * 塞进左侧。
 */
function parseSummaryRow(o: Record<string, unknown>, fallbackCwd: string): WorkspaceSummary | null {
  const info =
    o.info && typeof o.info === 'object' && !Array.isArray(o.info)
      ? (o.info as Record<string, unknown>)
      : {}
  const id =
    (typeof info.id === 'string' && info.id) ||
    (typeof o.session_id === 'string' && o.session_id) ||
    (typeof o.sessionId === 'string' && o.sessionId) ||
    ''
  if (!id) return null
  const summary =
    (typeof o.session_summary === 'string' && o.session_summary.trim()) ||
    (typeof o.sessionSummary === 'string' && o.sessionSummary.trim()) ||
    ''
  // TUI session_picker: last_active_at.unwrap_or(updated_at).
  const activityAt = pickSummaryActivityAt(o)
  return {
    sessionId: id,
    ...(typeof o.runtimeId === 'string' && o.runtimeId ? { runtimeId: o.runtimeId } : {}),
    cwd: (typeof info.cwd === 'string' && info.cwd) || fallbackCwd,
    ...(summary ? { title: summary } : {}),
    ...(typeof o.last_turn_summary === 'string' && o.last_turn_summary.trim()
      ? { lastTurnSummary: o.last_turn_summary.trim() }
      : typeof o.lastTurnSummary === 'string' && o.lastTurnSummary.trim()
        ? { lastTurnSummary: o.lastTurnSummary.trim() }
        : {}),
    ...(activityAt ? { updatedAt: activityAt } : {}),
    ...(typeof o.current_model_id === 'string' && o.current_model_id
      ? { currentModelId: o.current_model_id }
      : typeof o.currentModelId === 'string' && o.currentModelId
        ? { currentModelId: o.currentModelId }
        : {}),
    // 持久化的 reasoning_effort（agent summary）—— load 响应
    // models 缺 effort 时用它恢复用户原选档位。
    ...(typeof o.reasoning_effort === 'string' && o.reasoning_effort.trim()
      ? { reasoningEffort: o.reasoning_effort.trim() }
      : typeof o.reasoningEffort === 'string' && o.reasoningEffort.trim()
        ? { reasoningEffort: o.reasoningEffort.trim() }
        : {}),
    ...(typeof o.num_messages === 'number' && Number.isFinite(o.num_messages)
      ? { numMessages: o.num_messages }
      : typeof o.numMessages === 'number' && Number.isFinite(o.numMessages)
        ? { numMessages: o.numMessages }
        : {}),
  }
}

function usageObj(v: unknown): Record<string, unknown> | undefined {
  return v && typeof v === 'object' && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined
}

function usageNum(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined
}

function usageTicks(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

function parseUsageModel(o: Record<string, unknown>): SessionUsageModel {
  const out: SessionUsageModel = {}
  const set = (key: keyof SessionUsageModel, n: number | undefined) => {
    if (n != null) (out as Record<string, number>)[key] = n
  }
  set('inputTokens', usageNum(o.inputTokens ?? o.input_tokens))
  set('outputTokens', usageNum(o.outputTokens ?? o.output_tokens))
  set('totalTokens', usageNum(o.totalTokens ?? o.total_tokens))
  set('cachedReadTokens', usageNum(o.cachedReadTokens ?? o.cached_read_tokens))
  set('cacheCreationTokens', usageNum(o.cacheCreationTokens ?? o.cache_creation_tokens))
  set('reasoningTokens', usageNum(o.reasoningTokens ?? o.reasoning_tokens))
  set('modelCalls', usageNum(o.modelCalls ?? o.model_calls))
  set('apiDurationMs', usageNum(o.apiDurationMs ?? o.api_duration_ms))
  set('costUsdTicks', usageTicks(o.costUsdTicks ?? o.cost_usd_ticks))
  if (o.costEstimated === true) out.costEstimated = true
  if (o.costIsPartial === true || o.cost_is_partial === true) out.costIsPartial = true
  return out
}

/**
 * `x.ai/session/usage` 防御性解析：接受 `{ usage: PromptUsage }` 信封或
 * 扁平 PromptUsage，camelCase / snake_case 都行。脏数据降成空对象。
 */
export function parseSessionUsage(raw: unknown): SessionUsageData {
  const root = usageObj(raw)
  if (!root) return {}
  const inner = usageObj(root.usage) ?? root
  const modelRaw = usageObj(inner.modelUsage ?? inner.model_usage)
  const modelUsage: Record<string, SessionUsageModel> = {}
  if (modelRaw) {
    for (const [k, v] of Object.entries(modelRaw)) {
      const row = usageObj(v)
      if (row) modelUsage[k] = parseUsageModel(row)
    }
  }
  const numTurns = usageNum(inner.numTurns ?? inner.num_turns ?? inner.turns)
  const usageIsIncomplete =
    inner.usageIsIncomplete === true || inner.usage_is_incomplete === true
  return {
    ...parseUsageModel(inner),
    ...(Object.keys(modelUsage).length > 0 ? { modelUsage } : {}),
    ...(numTurns != null ? { numTurns } : {}),
    ...(usageIsIncomplete ? { usageIsIncomplete: true } : {}),
  }
}

function nativeHit(value: unknown, runtimeId: string): NativeSessionHit {
  const row = value as Partial<NativeSessionHit> | null
  if (!row || row.runtimeId !== runtimeId || typeof row.sessionId !== 'string' || !row.sessionId ||
      typeof row.cwd !== 'string' || typeof row.summary !== 'string' || typeof row.updatedAt !== 'string' ||
      (row.snippet != null && typeof row.snippet !== 'string')) throw new Error('原生会话归属或内容异常')
  return row as NativeSessionHit
}

type SearchPreview = (hits: NativeSessionHit[]) => void

function searchHits(value: unknown, provider: string) {
  if (!Array.isArray(value)) throw new Error('原生搜索结果格式错误')
  return value.map(row => nativeHit(row, provider))
}

// The Host writes one JSON object per SSE data line. Fragments may end in
// the middle of a character. Only a complete final result ends the search.
async function readSearchStream(res: Response, request: NativeSearchRequest, preview: SearchPreview, signal?: AbortSignal) {
  const reader = res.body!.getReader()
  const decoder = new TextDecoder()
  const byId = new Map<string, NativeSessionHit>()
  const abort = () => { void reader.cancel().catch(() => {}) }
  signal?.addEventListener('abort', abort, { once: true })
  let pending = ''
  try {
    signal?.throwIfAborted()
    for (;;) {
      const chunk = await reader.read()
      signal?.throwIfAborted()
      pending += decoder.decode(chunk.value, { stream: !chunk.done })
      const lines = pending.split('\n')
      pending = chunk.done ? '' : lines.pop() ?? ''
      for (const line of lines) {
        if (!line.startsWith('data:')) continue
        const packet = requireRpcObject(JSON.parse(line.slice(5)), SESSION_PATH.NativeSearch, res.status)
        assertRpcOk(res, packet, '原生会话搜索失败')
        const hits = searchHits(packet.result, request.runtimeId)
        if (packet.partial !== true) return hits
        for (const hit of hits) byId.set(hit.sessionId, hit)
        preview([...byId.values()].slice(0, request.limit || 20))
      }
      if (chunk.done) throw new Error('原生会话搜索已中断')
    }
  } finally {
    signal?.removeEventListener('abort', abort)
    abort()
    reader.releaseLock()
  }
}

export const sessionsRpc = {
  async searchNativeHistory(this: TransportCore, request: NativeSearchRequest, signal?: AbortSignal, preview?: SearchPreview) {
    const path = SESSION_PATH.NativeSearch
    if (preview && request.runtimeId === 'codex') {
      const res = await this.fetch(this.url(path), {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' }, body: JSON.stringify(request),
      }, { signal })
      if (res.ok && res.body && res.headers.get('Content-Type')?.startsWith('text/event-stream')) {
        return { hits: await readSearchStream(res, request, preview, signal), bootstrapping: false }
      }
      const data = await readRpcJson(res)
      assertRpcOk(res, data, '原生会话搜索失败')
      return { hits: searchHits(requireRpcObject(data, path, res.status).result, request.runtimeId), bootstrapping: false }
    }
    return { hits: searchHits(await postResult(this, path, request, { signal }), request.runtimeId), bootstrapping: false }
  },

  async archivedSessions(this: TransportCore, runtimeId: string) {
    const result = await postResult(this, SESSION_PATH.ArchivedSessions, { runtimeId })
    if (!Array.isArray(result)) throw new Error('原生归档列表格式错误')
    return result.map(row => nativeHit(row, runtimeId))
  },

  async changeArchive(this: TransportCore, change: ArchiveChange) {
    const result = await postResult(this, SESSION_PATH.ChangeArchive, change, { idempotencyKey: newIdempotencyKey() })
    return nativeHit(result, change.runtimeId)
  },

  async newSession(this: TransportCore, config: Partial<SessionConfig> & {
    /**
     * 幂等键。空状态发送时用 `promptId + ":session"`：同一次用户发送的
     * 「建会话 + 发 prompt」共享一个操作身份，重试不会多建一个会话。
     */
    idempotencyKey?: string
  } = {}) {
    const { idempotencyKey, ...body } = config
    const res = await this.fetch(this.url(SESSION_PATH.Create), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }, { idempotencyKey: idempotencyKey ?? newIdempotencyKey() })
    const data = await res.json()
    if (!res.ok || data.ok === false) throw new Error(data.error || 'session failed')
    return data
  },

  async listSessions(this: TransportCore): Promise<{ sessions: SessionInfo[]; nextCursor?: string; meta?: Record<string, unknown> }> {
    const res = await this.fetch(this.url(SESSION_PATH.List), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    const raw = await readRpcJson(res)
    assertRpcOk(res, raw, 'sessions failed')
    const data = requireRpcObject(raw, SESSION_PATH.List, res.status)
    const out: { sessions: SessionInfo[]; nextCursor?: string; meta?: Record<string, unknown> } = {
      sessions: Array.isArray(data.sessions) ? (data.sessions as SessionInfo[]) : [],
    }
    // 防御性解析：nextCursor 仅字符串时带上；meta 仅 object 时带上。
    if (typeof data.nextCursor === 'string') out.nextCursor = data.nextCursor
    if (data.meta && typeof data.meta === 'object' && !Array.isArray(data.meta)) {
      out.meta = data.meta as Record<string, unknown>
    }
    return out
  },

  async workspaceList(this: TransportCore): Promise<WorkspaceGroup[]> {
    const res = await this.fetch(this.url(SESSION_PATH.Workspaces), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `workspace list failed (${res.status})`)
    }
    const all = findObjectField(data, 'all_sessions')
    const groups: WorkspaceGroup[] = []
    if (!all) return groups
    for (const [cwd, raw] of Object.entries(all)) {
      if (!Array.isArray(raw)) continue
      const sessions: WorkspaceSummary[] = []
      for (const s of raw) {
        if (!s || typeof s !== 'object') continue
        const row = parseSummaryRow(s as Record<string, unknown>, cwd)
        if (row) sessions.push(row)
      }
      if (sessions.length > 0) groups.push({ cwd, label: cwd, sessions })
    }
    return groups
  },

  /**
   * POST /api/session-summaries/workspace-list-recent {limit} — 全部
   * workspace 中最近修改的 limit 个会话摘要（agent 按 last_active_at /
   * updated_at 排序；顶层是扁平数组，与 workspace-list 的按 cwd 分组
   * 结构不同，这里按 cwd 重新分组并保持 recent 顺序）。返回
   * { groups, count }：count = 实际返回条数（< limit 即没有更多）。
   */
  async workspaceListRecent(
    this: TransportCore,
    limit: number,
  ): Promise<{ groups: WorkspaceGroup[]; count: number }> {
    const raw = unwrapExtResult(
      await postResult(this, SESSION_PATH.Recent, { limit }),
    )
    // 防御：老 agent 没有该 ext 方法时返回空对象而非数组——按失败处理，
    // 让调用方走降级路径（全量 workspace-list），避免把现有列表清空。
    if (!Array.isArray(raw)) {
      throw new Error('workspace list recent: result is not an array')
    }
    const rows: WorkspaceSummary[] = []
    if (Array.isArray(raw)) {
      for (const s of raw) {
        if (!s || typeof s !== 'object') continue
        const row = parseSummaryRow(s as Record<string, unknown>, '')
        if (row) rows.push(row)
      }
    }
    const groups: WorkspaceGroup[] = []
    const byCwd = new Map<string, WorkspaceGroup>()
    for (const row of rows) {
      let g = byCwd.get(row.cwd)
      if (!g) {
        g = { cwd: row.cwd, label: row.cwd, sessions: [] }
        byCwd.set(row.cwd, g)
        groups.push(g)
      }
      g.sessions.push(row)
    }
    return { groups, count: rows.length }
  },

  async loadSession(this: TransportCore, 
    sessionId: string,
    cwd: string,
    meta?: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<{
    runtimeId?: string
    models?: unknown
    modes?: unknown
    configOptions?: unknown
    busy?: boolean
    compacting?: boolean
  }> {
    const res = await this.fetch(this.url(SESSION_PATH.Load), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, cwd, ...(meta ? { meta } : {}) } satisfies LoadRequest),
    }, { idempotencyKey: idempotencyKey ?? newIdempotencyKey() })
    const data = await res.json()
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `load session failed (${res.status})`)
    }
    return {
      ...(typeof data.runtimeId === 'string' && data.runtimeId ? { runtimeId: data.runtimeId } : {}),
      models: data.models,
      modes: data.modes,
      configOptions: data.configOptions,
      busy: data.busy === true,
      ...(data.compacting === true ? { compacting: true } : {}),
    }
  },

  /**
   * POST /api/session-updates — 一页历史信封。`detail` 见
   * {@link UpdatesRequest.detail}：缺省 = full = 信封逐字节原样（今天的
   * 行为），lite 只裁工具正文，meta 不回 updates 键。
   */
  async loadSessionHistory(this: TransportCore,
    sessionId: string,
    cwd: string,
    opts: Pick<UpdatesRequest, 'offset' | 'limit' | 'turnIndex' | 'parentSessionId' | 'detail'> = {},
  ): Promise<SessionHistoryPage> {
    const res = await this.fetch(this.url(SESSION_PATH.Updates), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, cwd, ...opts } satisfies UpdatesRequest),
    })
    const data = await res.json()
    if (!res.ok || data?.ok !== true) {
      throw new Error(data?.error || `history failed (${res.status})`)
    }
    if (data.sessionId !== sessionId) throw new Error('会话历史归属不匹配')
    if (data.projected === 'meta' ? 'updates' in data : !Array.isArray(data.updates)) {
      throw new Error('会话历史分页格式错误')
    }
    // 透传历史可以返回完整页，仅保留 Host 确认生效的投影。
    const { projected: rawProjected, promptPreviews: rawPreviews, ...rest } = data
    const projected =
      rawProjected === 'lite' || rawProjected === 'meta'
        ? (rawProjected as SessionHistoryProjected)
        : undefined
    // promptPreviews 是展示元数据（轮次目录）：非纯字符串数组一律按缺失
    // 处理，透传页可使用已加载轮目录。
    const promptPreviews = Array.isArray(rawPreviews)
      ? rawPreviews.filter((p): p is string => typeof p === 'string')
      : undefined
    return {
      ...rest,
      ...(projected ? { projected } : {}),
      ...(promptPreviews ? { promptPreviews } : {}),
    }
  },

  async status(this: TransportCore): Promise<HostStatus> {
    const res = await this.fetch(this.url(SESSION_PATH.Status))
    const raw = await readRpcJson(res)
    assertRpcOk(res, raw, 'status failed')
    return requireRpcObject(raw, SESSION_PATH.Status, res.status) as HostStatus
  },

  async sessionInfo(this: TransportCore, sessionId: string): Promise<SessionInfoDetail> {
    const res = await this.fetch(this.url(SESSION_PATH.Info), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId } satisfies Target),
    })
    const data = await res.json()
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `session info failed (${res.status})`)
    }
    // Host wraps the payload in { ok, session: {...} } — same convention as
    // /api/sessions (data.sessions). Unwrap so the fields land on the
    // SessionInfoDetail shape.
    if (data.session?.sessionId !== sessionId) throw new Error('会话信息归属不匹配')
    return data.session as SessionInfoDetail
  },

  async renameSession(this: TransportCore, title: string, sessionId: string, idempotencyKey?: string) {
    const res = await this.fetch(this.url(SESSION_PATH.Rename), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title, sessionId } satisfies RenameRequest),
    }, { idempotencyKey: idempotencyKey ?? newIdempotencyKey() })
    const data = await res.json()
    if (!res.ok || data.ok === false) throw new Error(data.error || 'rename failed')
    return data
  },

  async sessionDelete(this: TransportCore, sessionId: string, cwd: string, idempotencyKey?: string) {
    const res = await this.fetch(this.url(SESSION_PATH.Delete), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, cwd } satisfies Target),
    }, { idempotencyKey: idempotencyKey ?? newIdempotencyKey() })
    const data = await res.json()
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `session delete failed (${res.status})`)
    }
    return data
  },

  async sessionState(this: TransportCore, sessionId: string): Promise<SessionState> {
    const res = await this.fetch(this.url(SESSION_PATH.State), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId } satisfies Target),
    })
    const raw = await readRpcJson(res)
    assertRpcOk(res, raw, 'session state failed')
    const data = requireRpcObject(raw, SESSION_PATH.State, res.status) as Partial<SessionStateResponse>
    const row = data.session
    if (data.ok !== true || !row || row.sessionId !== sessionId || typeof row.busy !== 'boolean' ||
      typeof row.awaitingInput !== 'boolean' || !SessionPhaseValues.includes(row.state)) {
      throw new Error('会话状态与请求不匹配或格式无效')
    }
    return row
  },

  async sessionResume(this: TransportCore, opts: LoadRequest & {
    cwd: string
    /** 幂等键：同一次「恢复会话」重试复用。 */
    idempotencyKey?: string
  }): Promise<{
    runtimeId?: string
    predictionTurnId?: string
    deferred?: boolean
    models?: unknown
    modes?: unknown
    configOptions?: unknown
    busy?: boolean
    compacting?: boolean
  }> {
    const { body, idempotencyKey } = idempotentBody(opts)
    const res = (await unwrapExtResult(
      await postResult(this, SESSION_PATH.Resume, body, { idempotencyKey }),
    )) as Record<string, unknown> | null | undefined
    return {
      ...(typeof res?.runtimeId === 'string' && res.runtimeId ? { runtimeId: res.runtimeId } : {}),
      ...(typeof res?.predictionTurnId === 'string' ? { predictionTurnId: res.predictionTurnId } : {}),
      models: res?.models,
      modes: res?.modes,
      configOptions: res?.configOptions,
      ...(res?.deferred === true ? { deferred: true } : {}),
      busy: res?.busy === true,
      ...(res?.compacting === true ? { compacting: true } : {}),
    }
  },

  async sessionClose(this: TransportCore, opts: Pick<Target, 'sessionId'> & { idempotencyKey?: string }): Promise<unknown> {
    const { body, idempotencyKey } = idempotentBody(opts)
    return unwrapExtResult(await postResult(this, SESSION_PATH.Close, body, { idempotencyKey }))
  },

  async sessionInfoExt(this: TransportCore, opts: Pick<Target, 'sessionId'>): Promise<unknown> {
    return unwrapExtResult(await postResult(this, SESSION_PATH.Details, opts))
  },

  async sessionUsage(this: TransportCore, opts: Pick<Target, 'sessionId'>): Promise<SessionUsageData> {
    const raw = unwrapExtResult<unknown>(await postResult(this, SESSION_PATH.Usage, opts))
    return parseSessionUsage(raw)
  },

  async sessionStats(this: TransportCore, sessionId: string, cwd: string, signal?: AbortSignal): Promise<SessionStats> {
    const res = await this.fetch(this.url(SESSION_PATH.Stats), {
      signal,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ sessionId, cwd } satisfies Target),
    })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || data.ok === false) {
      throw new Error(data.error || `session stats failed (${res.status})`)
    }
    return parseSessionStats(data.stats)
  },
}
