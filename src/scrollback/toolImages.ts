import type { ToolCall } from '../api/types/tools'
import { codexImageRef } from '../lib/nativeMedia'

export function generatedImage(raw?: ToolCall) {
  if (raw?.runtimeId !== 'codex' || raw.status !== 'completed' || !raw.generatedImage) return
  const image = codexImageRef(raw.generatedImage)
  if (image && image.itemId === raw.toolCallId && image.index === '0') return image
}

/** ACP images are nested alongside text in tool content, not in rawOutput. */
export function toolImages(raw: ToolCall) {
  const images: Array<{ data: string; mimeType: string }> = []
  const blocks = Array.isArray(raw.content) ? raw.content : [raw.content]
  for (const block of blocks) {
    const image = block?.type === 'content' ? block.content : block
    if (image?.type !== 'image' || !image.data || typeof image.data !== 'string') continue
    const mimeType = image.mimeType ?? image.mime_type
    if (typeof mimeType !== 'string' || !/^image\/[\w.+-]+$/i.test(mimeType)) continue
    images.push({ data: image.data, mimeType })
  }
  return images
}

const AGY_IMAGE_NOTICE = /^Showing binary file of type (image\/(?:png|jpeg|webp|gif|bmp|svg\+xml))(?:\s*\([^)\r\n]*\))?\s*$/i

/** agy's read_file returns a text notice instead of image bytes. */
export function agyReadImageMime(raw: ToolCall, content?: string): string | undefined {
  if (raw.runtimeId !== 'agy' || !content) return undefined
  return AGY_IMAGE_NOTICE.exec(content.trim())?.[1].toLowerCase()
}

/**
 * Turn read-tool image content (data URI or bare base64) into a usable
 * <img> src; undefined when the content is not image-shaped (→ the
 * existing "(image)" text fallback). Bare base64 is wrapped with the wire
 * mime when one is present (image/png default).
 */
export function readImageSrc(content?: string, mime?: string): string | undefined {
  const c = content?.trim()
  if (!c) return undefined
  if (c.startsWith('data:')) return c
  // Stray "image/png;base64,…" prefix without the data: scheme.
  const m = c.match(/^([\w.+-]+\/[\w.+-]+);base64,(.+)$/)
  if (m) return `data:${m[1]};base64,${m[2]}`
  // Tiny GIFs may be shorter than the untyped base64 heuristic.
  const image = mime && /^image\/[\w.+-]+$/i.test(mime)
  if ((image || c.length > 64) && /^[A-Za-z0-9+/=\s]+$/.test(c)) {
    const mimeOk = mime && /^[\w.+-]+\/[\w.+-]+$/.test(mime) ? mime : 'image/png'
    return `data:${mimeOk};base64,${c.replace(/\s+/g, '')}`
  }
  return undefined
}
