import { blake3 } from '@noble/hashes/blake3.js'

/**
 * BLAKE3 hex of the previewed bytes — the evidence `x.ai/memory/forget`
 * compares against the store's own bytes, so a note edited after the preview
 * is refused instead of deleted (TUI: preview_hash).
 */
export function memoryContentHash(content: string): string {
  return Array.from(blake3(new TextEncoder().encode(content)))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
}
