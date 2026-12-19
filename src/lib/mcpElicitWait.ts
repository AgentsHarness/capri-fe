/**
 * URL-mode elicitation stays on screen after Accept: the JSON-RPC answer
 * has already gone out, and `x.ai/mcp/elicit_complete` is what dismisses
 * the "waiting" stage (TUI begin_url_waiting).
 */

export type UrlWait = {
  hostId?: string
  sessionId: string
  deadlineAt: number
  elicitationId: string
  serverName: string
  url: string
  message: string
}

let wait: UrlWait | null = null
let timer: ReturnType<typeof setTimeout> | undefined
const listeners = new Set<() => void>()

function emit() {
  for (const fn of listeners) fn()
}

export function urlWaitSnapshot(): UrlWait | null {
  return wait
}

export function subscribeUrlWait(fn: () => void): () => void {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function beginUrlWait(next: Omit<UrlWait, 'deadlineAt'>, onTimeout: () => void) {
  clearTimeout(timer)
  const duration = 15 * 60 * 1000
  const current = { ...next, deadlineAt: Date.now() + duration }
  wait = current
  timer = setTimeout(() => {
    if (wait !== current) return
    clearUrlWait()
    onTimeout()
  }, duration)
  emit()
  return current
}

export function clearUrlWait() {
  if (!wait) return
  clearTimeout(timer)
  wait = null
  emit()
}

/** Drop the waiting card when the complete notice matches id and, if both sides named a server, the server. */
export function dismissUrlWait(hostId: string | undefined, sessionId: string | undefined, elicitationId: string, serverName?: string) {
  if (!wait || wait.hostId !== hostId || wait.sessionId !== sessionId || wait.elicitationId !== elicitationId) return
  if (serverName && wait.serverName && serverName !== wait.serverName) return
  clearUrlWait()
}
