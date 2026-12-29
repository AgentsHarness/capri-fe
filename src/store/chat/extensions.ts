import { CAPABILITIES, type ExtensionKey } from '../../api/types/session.generated'
import { runtimeFeatures, type RuntimeFeatures } from './runtimeFeatures'
import { currentRuntime, extensionGranted } from './runtimes'
import type { ChatState } from './types'
import { sessionInUse, workspaceCan, workspaceScope } from './workspace'

export type Extension = Exclude<ExtensionKey, `${string}.manage`>

function knownAction(key: string): key is ExtensionKey {
  return key.includes('.') && CAPABILITIES.some(action => action === key)
}

export function extension(s: ChatState, key: Extension, manage = false): boolean {
  if (s.guestIdentity) return false
  const runtime = currentRuntime(s)
  const recovery = s.conn === 'error' && runtimeFeatures(runtime?.id, s)?.restart?.key === key
  if (!recovery && s.conn !== 'ready' && s.conn !== 'busy') return false
  const action = manage ? `${key}.manage` : key
  return knownAction(action) && extensionGranted(runtime, action)
}

function sessionReady(s: ChatState) {
  return !!s.sessionId && !s.historyLoading && !s.newSessionPending && !sessionInUse(s)
}

export function sessionExtension(s: ChatState, key: Extension, manage = false) {
  return sessionReady(s) && extension(s, key, manage)
}

function grantedFeature<K extends keyof RuntimeFeatures>(s: ChatState, name: K): RuntimeFeatures[K] | undefined {
  const runtime = currentRuntime(s)
  const slot = runtimeFeatures(runtime?.id, s, runtime?.capabilities)?.[name]
  if (!slot || !extension(s, slot.key, slot.manage)) return
  if (slot.workspaceWrite && !workspaceCan(s, 'mkdir')) return
  if (!slot.requires || extension(s, slot.requires)) return slot
}

// Missing-session feedback is only for commands the device actually granted.
export function missingFeatureSession(s: ChatState, name: keyof RuntimeFeatures) {
  return !s.sessionId && !!grantedFeature(s, name)?.session
}

export function feature<K extends keyof RuntimeFeatures>(s: ChatState, name: K): RuntimeFeatures[K] | undefined {
  const slot = grantedFeature(s, name)
  if (!slot?.session || sessionReady(s)) return slot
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

/** Resolve again before each request and after awaits, including session readiness. */
export function currentFeature<K extends keyof RuntimeFeatures>(get: () => ChatState, name: K, scope = extensionScope(get())) {
  return () => {
    const state = get()
    if (scope === extensionScope(state)) return feature(state, name)
  }
}

export function literalSlashPadding(s: ChatState) {
  return currentRuntime(s)?.capabilities.literalSlashPadding === true
}

export function inputOption(s: ChatState, key: 'literalSlashBlock' | 'queueShell') {
  return currentRuntime(s)?.capabilities[key] === true
}

/** Resolve device settings for an explicit runtime without selecting it or borrowing a session's grants. */
export function settingsView(s: ChatState, runtimeId: string): ChatState {
  return { ...s, sessionId: undefined, runtimeChoice: runtimeId }
}
