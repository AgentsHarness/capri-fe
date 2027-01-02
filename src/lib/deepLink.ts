/**
 * 通知/外链深链：`?host=<hostId>&session=<sessionId>`。
 *
 * 启动阶段捕获一次（早于门禁登录），进入主界面后消费并清掉地址栏里的
 * `host`/`session` 参数，避免后续刷新反复拉回旧会话。
 */

export type DeepLinkTarget = {
  hostId?: string
  sessionId?: string
}

let pending: DeepLinkTarget | null = null
let captured = false

export function parseDeepLink(search: string, pathname = '/'): DeepLinkTarget | null {
  if (pathname === '/host-settings') return null
  const params = new URLSearchParams(search)
  const hostId = params.get('host')?.trim() || undefined
  const sessionId = params.get('session')?.trim() || undefined
  if (!hostId && !sessionId) return null
  return { ...(hostId ? { hostId } : {}), ...(sessionId ? { sessionId } : {}) }
}

export function stripDeepLinkParams(urlLike: { pathname: string; search: string; hash: string }): string | null {
  const params = new URLSearchParams(urlLike.search)
  if (!params.has('host') && !params.has('session')) return null
  params.delete('host')
  params.delete('session')
  const qs = params.toString()
  return `${urlLike.pathname}${qs ? `?${qs}` : ''}${urlLike.hash}`
}

export function captureInitialDeepLink(): DeepLinkTarget | null {
  if (captured) return pending
  captured = true
  if (typeof window === 'undefined') return null
  pending = parseDeepLink(window.location.search, window.location.pathname)
  return pending
}

export function peekDeepLink(): DeepLinkTarget | null {
  return pending
}

export function consumeDeepLink(): void {
  pending = null
  if (typeof window === 'undefined') return
  const cleaned = stripDeepLinkParams(window.location)
  if (cleaned !== null) {
    window.history.replaceState(null, '', cleaned)
  }
}

export function resetDeepLinkForTest(next: DeepLinkTarget | null = null, isCaptured = false): void {
  pending = next
  captured = isCaptured
}
