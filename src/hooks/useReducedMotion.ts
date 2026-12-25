import { useSyncExternalStore } from 'react'

const QUERY = '(prefers-reduced-motion: reduce)'

let cachedFn: typeof window.matchMedia | undefined
let cachedMedia: MediaQueryList | null = null

function getMedia(): MediaQueryList | null {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    cachedFn = undefined
    cachedMedia = null
    return null
  }
  if (cachedFn !== window.matchMedia || !cachedMedia) {
    cachedFn = window.matchMedia
    cachedMedia = window.matchMedia(QUERY)
  }
  return cachedMedia
}

export function prefersReducedMotion(): boolean {
  return getMedia()?.matches ?? false
}

function subscribe(cb: () => void): () => void {
  const m = getMedia()
  if (!m) return () => {}
  m.addEventListener?.('change', cb)
  return () => m.removeEventListener?.('change', cb)
}

export function useReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, prefersReducedMotion, () => false)
}
