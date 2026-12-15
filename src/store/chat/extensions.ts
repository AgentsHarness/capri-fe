import { CAPABILITIES, type ExtensionKey } from '../../api/types/session.generated'
import { currentRuntime, extensionGranted } from './runtimes'
import type { ChatState } from './types'
import { workspaceScope } from './workspace'

export type Extension = Exclude<ExtensionKey, `${string}.manage`>

function knownAction(key: string): key is ExtensionKey {
  return key.includes('.') && CAPABILITIES.some(action => action === key)
}

export function extension(s: ChatState, key: Extension, manage = false): boolean {
  if (s.guestIdentity || (s.conn !== 'ready' && s.conn !== 'busy' && !(key === 'grok.restart' && s.conn === 'error'))) return false
  const action = manage ? `${key}.manage` : key
  return knownAction(action) && extensionGranted(currentRuntime(s), action)
}

export function sessionExtension(s: ChatState, key: Extension, manage = false) {
  return !!s.sessionId && !s.historyLoading && !s.newSessionPending && extension(s, key, manage)
}

export function extensionScope(s: ChatState) {
  const runtime = currentRuntime(s)
  return JSON.stringify([workspaceScope(s), s.runtimeHost, s.guestIdentity?.guest?.id, runtime?.id,
    runtime?.capabilities, s.conn === 'busy' || s.conn === 'ready'])
}

export function currentExtension(get: () => ChatState, key: Extension, manage = false) {
  const scope = extensionScope(get())
  return () => scope === extensionScope(get()) && extension(get(), key, manage)
}

export function literalSlashPadding(s: ChatState) {
  return currentRuntime(s)?.capabilities.literalSlashPadding === true
}

export function inputOption(s: ChatState, key: 'literalSlashBlock' | 'queueShell') {
  return currentRuntime(s)?.capabilities[key] === true
}

export function hasAdvancedActions(s: ChatState) {
  return extension(s, 'grok.agents') || extension(s, 'grok.personas') || sessionExtension(s, 'grok.memory') || sessionExtension(s, 'host.goal')
}
