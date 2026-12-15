import { CAPABILITIES, type ExtensionKey } from '../../api/types/session.generated'
import { runtimeFeatures, type RuntimeFeatures } from './runtimeFeatures'
import { currentRuntime, extensionGranted } from './runtimes'
import type { ChatState } from './types'
import { workspaceScope } from './workspace'

export type Extension = Exclude<ExtensionKey, `${string}.manage`>

function knownAction(key: string): key is ExtensionKey {
  return key.includes('.') && CAPABILITIES.some(action => action === key)
}

export function extension(s: ChatState, key: Extension, manage = false): boolean {
  if (s.guestIdentity) return false
  const runtime = currentRuntime(s)
  const recovery = s.conn === 'error' && runtimeFeatures(runtime?.id)?.restart?.key === key
  if (!recovery && s.conn !== 'ready' && s.conn !== 'busy') return false
  const action = manage ? `${key}.manage` : key
  return knownAction(action) && extensionGranted(runtime, action)
}

export function sessionExtension(s: ChatState, key: Extension, manage = false) {
  return !!s.sessionId && !s.historyLoading && !s.newSessionPending && extension(s, key, manage)
}

export function feature<K extends keyof RuntimeFeatures>(s: ChatState, name: K): RuntimeFeatures[K] | undefined {
  const slot = runtimeFeatures(currentRuntime(s)?.id)?.[name]
  if (!slot) return
  const allowed = slot.session ? sessionExtension : extension
  if (allowed(s, slot.key, slot.manage)) return slot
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
  return !!(feature(s, 'agents') || feature(s, 'personas') || feature(s, 'memory') || sessionExtension(s, 'host.goal'))
}
