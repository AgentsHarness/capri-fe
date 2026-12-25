import { useSyncExternalStore } from 'react'

export function isDocumentVisible(): boolean {
  if (typeof document === 'undefined') return true
  return document.visibilityState !== 'hidden'
}

export function subscribeVisibility(cb: () => void): () => void {
  if (typeof document === 'undefined') return () => {}
  document.addEventListener('visibilitychange', cb)
  return () => document.removeEventListener('visibilitychange', cb)
}

export function useDocumentVisible(): boolean {
  return useSyncExternalStore(subscribeVisibility, isDocumentVisible, () => true)
}
