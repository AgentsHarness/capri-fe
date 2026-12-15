import { CAPABILITY_SINCE, type ExtensionKey } from '../../api/types/session.generated'
import { extensionGranted, viewRuntime } from './runtimes'
import type { ChatState } from './types'
import { workspaceScope } from './workspace'

export type Extension = Exclude<ExtensionKey, `${string}.manage`>

function knownAction(key: string): key is ExtensionKey {
  return key.includes('.') && Object.hasOwn(CAPABILITY_SINCE, key)
}

// A pre-catalog hello came from the single native backend. V3 made the
// old group authoritative. V9 requires each compiled operation separately.
export function extension(s: ChatState, key: Extension, manage = false, id = viewRuntime(s)): boolean {
  if (s.guestIdentity || !s.hostId || s.runtimeHost !== s.hostId || (s.selectedHostId && s.selectedHostId !== s.hostId) ||
    (s.conn !== 'ready' && s.conn !== 'busy' && !(key === 'grok.restart' && s.conn === 'error'))) return false
  const info = s.runtimes?.find(item => item.id === id)
  if (s.runtimes && !info?.available) return false
  const action = manage ? `${key}.manage` : key
  return knownAction(action) && extensionGranted(info, id, action)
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
  return info?.capabilities.literalSlashPadding ?? ((info?.capabilityVersion ?? 0) < CAPABILITY_SINCE.literalSlashPadding && id === 'pi')
}

export function inputOption(s: ChatState, key: 'literalSlashBlock' | 'queueShell') {
  const id = viewRuntime(s)
  const info = s.runtimes?.find(item => item.id === id)
  return info?.capabilities[key] ?? ((info?.capabilityVersion ?? 0) < CAPABILITY_SINCE[key] && id === 'grok' && info?.capabilities.grokExtensions !== false)
}

export function hasAdvancedActions(s: ChatState) {
  return extension(s, 'grok.agents') || extension(s, 'grok.personas') || sessionExtension(s, 'grok.memory') || sessionExtension(s, 'host.goal')
}
