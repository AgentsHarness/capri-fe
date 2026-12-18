import { AccessTokenError, type TransportCore } from '../transport'

type JsonObject = Record<string, unknown>

export function isJsonObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function responseError(data: unknown): string | undefined {
  if (!isJsonObject(data)) return undefined
  const value = data.error ?? data.message
  if (typeof value === 'string' && value.trim()) return value
  if (value == null || value === false || value === '') return undefined
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

/** Read an RPC response without turning an empty or invalid body into a parse error. */
export async function readRpcJson(res: Response): Promise<unknown | undefined> {
  try {
    return await res.json()
  } catch {
    return undefined
  }
}

/** Apply the HTTP/RPC success convention while retaining the host's error text. */
export function assertRpcOk(res: Response, data: unknown, fallback: string): void {
  if (!res.ok || (isJsonObject(data) && data.ok === false)) {
    throw Object.assign(new Error(responseError(data) || `${fallback} (${res.status})`), {
      httpStatus: res.status, code: isJsonObject(data) ? data.code : undefined,
    })
  }
}

/**
 * Hub 管理端点（host 注册表 / 配对码 / prefs）的公用判断：401 抛
 * {@link AccessTokenError} 交给上层重新授权，其余状态码与 `ok:false`
 * 走 {@link assertRpcOk}，保留 host 的 error 文案与调用方的 fallback。
 */
export function assertHubOk(res: Response, data: unknown, fallback: string): void {
  if (res.status === 401) {
    throw new AccessTokenError(responseError(data) || '需要有效的访问 token')
  }
  assertRpcOk(res, data, fallback)
}

export function requireRpcObject(
  data: unknown,
  path: string,
  status: number,
): JsonObject {
  if (!isJsonObject(data)) {
    throw new Error(`${path} returned invalid JSON response (${status})`)
  }
  return data
}

/**
 * Capri 结果信封：POST {path} → `{ok, result}`, 返回 `result`。
 * `opts.timeoutMs = 0` 关掉传输层的硬超时（默认 30s）——时长由模型调用
 * 决定的命令（memory flush / dream）用它对齐 TUI：pager 的那两个命令
 * 一直等到 agent 回复，不设截止。
 */
export async function postResult(
  core: TransportCore,
  path: string,
  body: Record<string, unknown>,
  opts: { timeoutMs?: number; idempotencyKey?: string; signal?: AbortSignal } = {},
): Promise<unknown> {
    const init = {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }
    // 第三参只在显式给了 timeoutMs / idempotencyKey 时才传：默认调用的
    // wire 形状保持两参（既有测试与调用方都按 (url, init) 断言）。
    const fetchOpts =
      opts.timeoutMs != null || opts.idempotencyKey != null || opts.signal != null
        ? {
            ...(opts.timeoutMs != null ? { timeoutMs: opts.timeoutMs } : {}),
            ...(opts.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : {}),
            ...(opts.signal ? { signal: opts.signal } : {}),
          }
        : undefined
    const res = fetchOpts
      ? await core.fetch(core.url(path), init, fetchOpts)
      : await core.fetch(core.url(path), init)
    const data = await readRpcJson(res)
    assertRpcOk(res, data, path + ' failed')
    return isJsonObject(data) ? data.result : undefined
  }

export function findField(root: unknown, key: string): unknown {
  const seen = new Set<unknown>()
  const walk = (v: unknown, depth: number): unknown => {
    if (v == null || depth > 6) return undefined
    if (typeof v !== 'object' || Array.isArray(v)) return undefined
    if (seen.has(v)) return undefined
    seen.add(v)
    const o = v as Record<string, unknown>
    if (key in o && o[key] !== undefined && o[key] !== null) return o[key]
    for (const k of ['result', 'data', 'payload']) {
      const found = walk(o[k], depth + 1)
      if (found !== undefined) return found
    }
    return undefined
  }
  return walk(root, 0)
}

export function findArrayField(root: unknown, key: string): unknown[] {
  const seen = new Set<unknown>()
  const walk = (v: unknown, depth: number): unknown[] | null => {
    if (v == null || depth > 6) return null
    if (typeof v !== 'object') return null
    if (seen.has(v)) return null
    seen.add(v)
    if (Array.isArray(v)) return null
    const o = v as Record<string, unknown>
    if (Array.isArray(o[key])) return o[key]
    for (const k of ['result', 'data', 'payload']) {
      const found = walk(o[k], depth + 1)
      if (found) return found
    }
    return null
  }
  return walk(root, 0) ?? []
}

export function findObjectField(
  root: unknown,
  key: string,
): Record<string, unknown> | undefined {
  const seen = new Set<unknown>()
  const walk = (v: unknown, depth: number): Record<string, unknown> | undefined => {
    if (v == null || depth > 6) return undefined
    if (typeof v !== 'object' || Array.isArray(v)) return undefined
    if (seen.has(v)) return undefined
    seen.add(v)
    const o = v as Record<string, unknown>
    if (o[key] && typeof o[key] === 'object' && !Array.isArray(o[key])) {
      return o[key] as Record<string, unknown>
    }
    for (const k of ['result', 'data', 'payload']) {
      const found = walk(o[k], depth + 1)
      if (found) return found
    }
    return undefined
  }
  return walk(root, 0)
}

export function unwrapExtResult<T>(raw: unknown): T {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const o = raw as Record<string, unknown>
    if ('result' in o) {
      if (o.error != null && o.error !== false && o.error !== '') {
        throw new Error(
          typeof o.error === 'string' ? o.error : JSON.stringify(o.error),
        )
      }
      if (o.result != null) return o.result as T
    }
  }
  return raw as T
}

export function pickSummaryActivityAt(o: Record<string, unknown>): string | undefined {
  for (const key of ['last_active_at', 'lastActiveAt', 'updated_at', 'updatedAt'] as const) {
    const v = o[key]
    if (typeof v === 'string' && v) return v
  }
  return undefined
}
