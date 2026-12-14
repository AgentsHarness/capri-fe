import { viewRuntime } from './runtimes'
import type { ChatState } from './types'
import { workspaceScope } from './workspace'

export type Extension = 'grok.agents' | 'grok.personas' | 'grok.settings' | 'grok.models'
  | 'grok.memory' | 'host.goal' | 'grok.mcp' | 'grok.skills' | 'grok.hooks' | 'grok.workflows'
  | 'grok.plugins' | 'grok.mcp.auth' | 'grok.mcp.call' | 'grok.fs' | 'grok.historySearch'
  | 'grok.mode' | 'grok.plan' | 'grok.recap' | 'grok.btw' | 'grok.loop' | 'grok.media'
  | 'grok.sessions' | 'grok.scheduler' | 'grok.restart' | 'grok.billing'

// A pre-catalog hello came from the single native backend. V3 made the
// old group authoritative. V9 requires each compiled operation separately.
export function extension(s: ChatState, key: Extension, manage = false, id = viewRuntime(s)): boolean {
  if (s.guestIdentity || !s.hostId || s.runtimeHost !== s.hostId || (s.selectedHostId && s.selectedHostId !== s.hostId) ||
    (s.conn !== 'ready' && s.conn !== 'busy' && !(key === 'grok.restart' && s.conn === 'error'))) return false
  const info = s.runtimes?.find(item => item.id === id)
  if (s.runtimes && !info?.available) return false
  const caps = info?.capabilities ?? {}
  const version = info?.capabilityVersion ?? 0
  if (caps.grokExtensions === false || caps[key] === false) return false
  if (key === 'grok.mode' && !(caps.permissions ?? (version < 9 && id === 'grok'))) return false
  if (key === 'grok.billing' && !caps.billing) return false
  const legacy = version < 9 && (caps.grokExtensions === true || (id === 'grok' && version < 3) || key === 'grok.billing')
  if (!(caps[key] ?? legacy)) return false
  if (key === 'grok.mcp.auth' || key === 'grok.mcp.call') return extension(s, 'grok.mcp', false, id)
  return !manage || (caps[`${key}.manage`] ?? legacy)
}

export function sessionExtension(s: ChatState, key: Extension, manage = false) {
  return !!s.sessionId && !s.historyLoading && !s.newSessionPending && extension(s, key, manage)
}

export function extensionScope(s: ChatState) {
  const runtime = s.runtimes?.find(item => item.id === viewRuntime(s))
  return JSON.stringify([workspaceScope(s), s.runtimeHost, s.guestIdentity?.guest?.id, runtime?.capabilityVersion,
    runtime?.capabilities, s.conn === 'busy' || s.conn === 'ready'])
}

export function currentExtension(get: () => ChatState, key: Extension, manage = false) {
  const scope = extensionScope(get())
  return () => scope === extensionScope(get()) && extension(get(), key, manage)
}

export function literalSlashPadding(s: ChatState) {
  const id = viewRuntime(s)
  const info = s.runtimes?.find(item => item.id === id)
  return info?.capabilities.literalSlashPadding ?? ((info?.capabilityVersion ?? 0) < 9 && id === 'pi')
}

export function inputOption(s: ChatState, key: 'literalSlashBlock' | 'queueShell') {
  const id = viewRuntime(s)
  const info = s.runtimes?.find(item => item.id === id)
  return info?.capabilities[key] ?? ((info?.capabilityVersion ?? 0) < 9 && id === 'grok' && info?.capabilities.grokExtensions !== false)
}

export function hasAdvancedActions(s: ChatState) {
  return extension(s, 'grok.agents') || extension(s, 'grok.personas') || sessionExtension(s, 'grok.memory') || sessionExtension(s, 'host.goal')
}
